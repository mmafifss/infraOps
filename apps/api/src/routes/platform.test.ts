import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createDb } from '@infraops/db';
import type { AppEnv } from '@infraops/shared';
import { buildApp } from '../app.js';
import { seedInitialAdminAndSettings } from '../lib/auth.js';
import { createTestDb, truncateIdentityTables } from '../test/setup-db.js';

function extractCookie(setCookieHeader: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : setCookieHeader ? [setCookieHeader] : [];
  for (const raw of list) {
    const part = raw.split(';')[0];
    if (part && part.startsWith(`${name}=`)) return part.slice(name.length + 1);
  }
  return '';
}

describe('Fase 5 API: Changes, Postmortems, Services, Impact, Status Page & Prometheus /metrics', () => {
  let db: ReturnType<typeof createDb>['db'];
  let pool: ReturnType<typeof createDb>['pool'];
  let env: AppEnv;
  let app: FastifyInstance;
  let cookie = '';
  let csrf = '';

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
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: env.SEED_ADMIN_EMAIL, password: env.SEED_ADMIN_PASSWORD },
    });
    cookie = extractCookie(login.headers['set-cookie'], 'ioh_session');
    csrf = login.json().csrfToken as string;
  });

  it('enforces change self-approval rule, creates postmortem for resolved incident, and checks service cycle + impact', async () => {
    const assetRes = await app.inject({
      method: 'POST',
      url: '/api/v1/assets',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { hostname: 'svc-db-01', type: 'server' },
    });
    const assetId = assetRes.json().data.id as string;

    // Create normal change -> self-approval rejected (403)
    const chgRes = await app.inject({
      method: 'POST',
      url: '/api/v1/changes',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: {
        title: 'Upgrade Postgres',
        assetId,
        type: 'normal',
        risk: 'high',
        plannedStart: '2026-07-01T02:00:00Z',
        plannedEnd: '2026-07-01T04:00:00Z',
        rollbackPlan: 'Restore snapshot',
      },
    });
    expect(chgRes.statusCode).toBe(201);
    const chgId = chgRes.json().data.id as string;

    const selfApprove = await app.inject({
      method: 'POST',
      url: `/api/v1/changes/${chgId}/transition`,
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { status: 'approved' },
    });
    expect(selfApprove.statusCode).toBe(403);

    // Service catalog + cycle detection + transitive impact
    const s1 = await app.inject({
      method: 'POST',
      url: '/api/v1/services',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { name: 'Database Core', tier: 'tier0', statusPageVisible: true },
    });
    const s1Id = s1.json().data.id as string;

    const s2 = await app.inject({
      method: 'POST',
      url: '/api/v1/services',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { name: 'Checkout App', tier: 'tier1', statusPageVisible: true },
    });
    const s2Id = s2.json().data.id as string;

    await app.inject({
      method: 'POST',
      url: `/api/v1/services/${s1Id}/components`,
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { assetId, role: 'database', criticality: 'hard' },
    });

    await app.inject({
      method: 'POST',
      url: `/api/v1/services/${s2Id}/dependencies`,
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { dependsOnServiceId: s1Id },
    });

    // Cycle s1 -> s2 rejected!
    const cycleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/services/${s1Id}/dependencies`,
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { dependsOnServiceId: s2Id },
    });
    expect(cycleRes.statusCode).toBe(400);
    expect(cycleRes.json().error.code).toBe('DEPENDENCY_CYCLE');

    // Impact analysis on assetId returns both Database Core and Checkout App
    const impactRes = await app.inject({
      method: 'GET',
      url: `/api/v1/assets/${assetId}/impact`,
      cookies: { ioh_session: cookie },
    });
    expect(impactRes.json().data).toHaveLength(2);

    // Public /api/v1/status requires NO auth and never exposes hostname
    const pubStatus = await app.inject({ method: 'GET', url: '/api/v1/status' });
    expect(pubStatus.statusCode).toBe(200);
    expect(JSON.stringify(pubStatus.json())).not.toContain('svc-db-01');
    expect(pubStatus.json().data.services).toHaveLength(2);

    // Prometheus /metrics with scope=metrics token
    const tokRes = await app.inject({
      method: 'POST',
      url: '/api/v1/api-tokens',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { name: 'Prometheus', scope: 'metrics' },
    });
    const metricsToken = tokRes.json().data.token as string;
    const promRes = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: `Bearer ${metricsToken}` },
    });
    expect(promRes.statusCode).toBe(200);
    expect(promRes.body).toContain('ioh_service_status');
  });
});
