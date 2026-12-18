import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { docSpaces, users } from '@infraops/db';
import type { Database, DbPool } from '@infraops/db';
import { buildApp } from '../app.js';
import { hashPassword, seedInitialAdminAndSettings } from '../lib/auth.js';
import { createTestDb, truncateIdentityTables } from '../test/setup-db.js';

async function loginAs(app: FastifyInstance, email: string, password: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password },
  });
  const cookie = res.cookies[0];
  const body = res.json<{ csrfToken: string }>();
  return { cookie: `${cookie?.name ?? 'ioh_session'}=${cookie?.value ?? ''}`, csrf: body.csrfToken };
}

describe('Knowledge Base, Glossary & RBAC Authz Matrix', () => {
  let app: FastifyInstance;
  let db: Database;
  let pool: DbPool;

  beforeAll(async () => {
    const setup = await createTestDb();
    db = setup.db;
    pool = setup.pool;
    const built = await buildApp({ db, env: setup.env });
    app = built.app;
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  beforeEach(async () => {
    await truncateIdentityTables(db);
    const pwHash = await hashPassword('OperatorPass123!');
    await db.insert(users).values([
      { name: 'Op User', email: 'op@infraops.local', passwordHash: pwHash, role: 'operator' },
      { name: 'Viewer User', email: 'view@infraops.local', passwordHash: pwHash, role: 'viewer' },
    ]);
  });

  it('enforces RBAC negative matrix: viewer=403 on operator/admin, operator=403 on admin', async () => {
    const viewer = await loginAs(app, 'view@infraops.local', 'OperatorPass123!');
    const operator = await loginAs(app, 'op@infraops.local', 'OperatorPass123!');

    // Viewer cannot create assets, changes, or documents
    const vAsset = await app.inject({
      method: 'POST',
      url: '/api/v1/assets',
      headers: { cookie: viewer.cookie, 'x-csrf-token': viewer.csrf },
      payload: { hostname: 'forbidden-host', type: 'server' },
    });
    expect(vAsset.statusCode).toBe(403);

    const vGlossary = await app.inject({
      method: 'POST',
      url: '/api/v1/glossary',
      headers: { cookie: viewer.cookie, 'x-csrf-token': viewer.csrf },
      payload: { term: 'TEST', definitionId: 'Definisi', category: 'general' },
    });
    expect(vGlossary.statusCode).toBe(403);

    // Operator cannot access admin-only endpoints (settings PUT, users, integrations)
    const opSettings = await app.inject({
      method: 'PUT',
      url: '/api/v1/settings',
      headers: { cookie: operator.cookie, 'x-csrf-token': operator.csrf },
      payload: { retention_days: 60 },
    });
    expect(opSettings.statusCode).toBe(403);

    const opUsers = await app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: { cookie: operator.cookie },
    });
    expect(opUsers.statusCode).toBe(403);
  });

  it('blocks secrets on document save (422) and supports versioning + optimistic lock (409)', async () => {
    const operator = await loginAs(app, 'op@infraops.local', 'OperatorPass123!');
    const [space] = await db
      .insert(docSpaces)
      .values({ name: 'Runbooks', slug: 'runbooks', sortOrder: 1 })
      .returning();

    const secretAttempt = await app.inject({
      method: 'POST',
      url: '/api/v1/documents',
      headers: { cookie: operator.cookie, 'x-csrf-token': operator.csrf },
      payload: {
        spaceId: space!.id,
        title: 'Runbook Rahasia',
        docType: 'runbook',
        contentMarkdown: 'Token: ioh_secret_token_1234567890abcdef',
      },
    });
    expect(secretAttempt.statusCode).toBe(422);
    expect(secretAttempt.json<{ error: { code: string } }>().error.code).toBe('SECRET_DETECTED');

    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/v1/documents',
      headers: { cookie: operator.cookie, 'x-csrf-token': operator.csrf },
      payload: {
        spaceId: space!.id,
        title: 'Runbook Nginx',
        docType: 'runbook',
        contentMarkdown: '# Langkah\nRestart nginx',
      },
    });
    expect(createdRes.statusCode).toBe(201);
    const docId = createdRes.json<{ data: { id: string } }>().data.id;

    // Optimistic lock mismatch -> 409
    const conflictRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/documents/${docId}`,
      headers: { cookie: operator.cookie, 'x-csrf-token': operator.csrf },
      payload: { expectedVersion: 99, contentMarkdown: 'ubah' },
    });
    expect(conflictRes.statusCode).toBe(409);

    // Valid update -> v2
    const okPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/documents/${docId}`,
      headers: { cookie: operator.cookie, 'x-csrf-token': operator.csrf },
      payload: { expectedVersion: 1, contentMarkdown: '# Langkah\nReload nginx' },
    });
    expect(okPatch.statusCode).toBe(200);
    expect(okPatch.json<{ data: { currentVersion: number } }>().data.currentVersion).toBe(2);
  });
});
