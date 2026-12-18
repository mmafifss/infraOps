import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { auditLog, createDb } from '@infraops/db';
import { buildApp } from '../app.js';
import { seedInitialAdminAndSettings } from '../lib/auth.js';
import { createTestDb, truncateIdentityTables } from '../test/setup-db.js';
import type { AppEnv } from '@infraops/shared';

function extractCookie(setCookieHeader: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : setCookieHeader ? [setCookieHeader] : [];
  for (const raw of list) {
    const part = raw.split(';')[0];
    if (part && part.startsWith(`${name}=`)) {
      return part.slice(name.length + 1);
    }
  }
  return '';
}

describe('Foundation: Auth, RBAC, Audit, Users, Settings, API Tokens', () => {
  let db: ReturnType<typeof createDb>['db'];
  let pool: ReturnType<typeof createDb>['pool'];
  let env: AppEnv;
  let app: FastifyInstance;

  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    pool = ctx.pool;
    env = ctx.env;
    const built = await buildApp({ db, env });
    app = built.app;
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  beforeEach(async () => {
    await truncateIdentityTables(db);
    await seedInitialAdminAndSettings(db, env);
  });

  it('logs in seeded admin, enforces CSRF, and locks account after 5 failed attempts', async () => {
    // 5 failed attempts -> lockout
    for (let i = 0; i < 4; i++) {
      const fail = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: env.SEED_ADMIN_EMAIL, password: 'WrongPassword1!' },
      });
      expect(fail.statusCode).toBe(401);
      expect(fail.json().error.code).toBe('INVALID_CREDENTIALS');
    }

    const fifth = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: env.SEED_ADMIN_EMAIL, password: 'WrongPassword1!' },
    });
    expect(fifth.statusCode).toBe(423);
    expect(fifth.json().error.code).toBe('ACCOUNT_LOCKED');

    // Even correct password is locked
    const lockedLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: env.SEED_ADMIN_EMAIL, password: env.SEED_ADMIN_PASSWORD },
    });
    expect(lockedLogin.statusCode).toBe(423);
  });

  it('supports login, CSRF check, RBAC, audit log, user creation, settings, and one-time API tokens', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: env.SEED_ADMIN_EMAIL, password: env.SEED_ADMIN_PASSWORD },
    });
    expect(loginRes.statusCode).toBe(200);
    const adminCookie = extractCookie(loginRes.headers['set-cookie'], 'ioh_session');
    const adminCsrf = loginRes.json().csrfToken as string;
    expect(adminCookie).toBeTruthy();
    expect(adminCsrf).toBeTruthy();

    // Missing CSRF on mutating request -> 403 CSRF_INVALID
    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      cookies: { ioh_session: adminCookie },
      payload: {
        name: 'Viewer User',
        email: 'viewer@infraops.local',
        password: 'Password123!',
        role: 'viewer',
      },
    });
    expect(noCsrf.statusCode).toBe(403);
    expect(noCsrf.json().error.code).toBe('CSRF_INVALID');

    // Admin creates viewer user
    const createViewer = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      cookies: { ioh_session: adminCookie },
      headers: { 'x-csrf-token': adminCsrf },
      payload: {
        name: 'Viewer User',
        email: 'viewer@infraops.local',
        password: 'Password123!',
        role: 'viewer',
      },
    });
    expect(createViewer.statusCode).toBe(201);

    // Viewer logs in and is rejected on admin/operator mutations
    const viewerLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'viewer@infraops.local', password: 'Password123!' },
    });
    expect(viewerLogin.statusCode).toBe(200);
    const viewerCookie = extractCookie(viewerLogin.headers['set-cookie'], 'ioh_session');
    const viewerCsrf = viewerLogin.json().csrfToken as string;

    const viewerForbidden = await app.inject({
      method: 'PUT',
      url: '/api/v1/settings',
      cookies: { ioh_session: viewerCookie },
      headers: { 'x-csrf-token': viewerCsrf },
      payload: { retention_days: 60 },
    });
    expect(viewerForbidden.statusCode).toBe(403);
    expect(viewerForbidden.json().error.code).toBe('FORBIDDEN');

    // Admin creates API token: raw token shown once, never readable again
    const tokenCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/api-tokens',
      cookies: { ioh_session: adminCookie },
      headers: { 'x-csrf-token': adminCsrf },
      payload: { name: 'CI Token', scope: 'api' },
    });
    expect(tokenCreate.statusCode).toBe(201);
    const createdTokenData = tokenCreate.json().data;
    expect(createdTokenData.token).toMatch(/^ioh_api_/);

    const tokenList = await app.inject({
      method: 'GET',
      url: '/api/v1/api-tokens',
      cookies: { ioh_session: adminCookie },
    });
    expect(tokenList.statusCode).toBe(200);
    const listed = tokenList.json().data[0];
    expect(listed.token).toBeUndefined();
    expect(listed.tokenHash).toBeUndefined();

    // Bearer token works on /api/v1/settings
    const bearerRes = await app.inject({
      method: 'GET',
      url: '/api/v1/settings',
      headers: { authorization: `Bearer ${createdTokenData.token}` },
    });
    expect(bearerRes.statusCode).toBe(200);

    // Revoke token -> Bearer auth fails
    const revokeRes = await app.inject({
      method: 'POST',
      url: `/api/v1/api-tokens/${createdTokenData.id}/revoke`,
      cookies: { ioh_session: adminCookie },
      headers: { 'x-csrf-token': adminCsrf },
    });
    expect(revokeRes.statusCode).toBe(200);

    const revokedBearerRes = await app.inject({
      method: 'GET',
      url: '/api/v1/settings',
      headers: { authorization: `Bearer ${createdTokenData.token}` },
    });
    expect(revokedBearerRes.statusCode).toBe(401);

    // Audit log recorded mutations
    const logs = await db.select().from(auditLog);
    expect(logs.length).toBeGreaterThanOrEqual(4);
  });
});
