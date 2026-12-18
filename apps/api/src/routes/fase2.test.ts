import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { alerts, createDb, eq } from '@infraops/db';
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

describe('Fase 2 API: Metrics, Backups, Incidents, Runbooks, MTTR/MTTD', () => {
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

  it('ingests agent metrics via Bearer token and queries asset metrics', async () => {
    const assetRes = await app.inject({
      method: 'POST',
      url: '/api/v1/assets',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { hostname: 'db-node-01', type: 'server' },
    });
    const assetId = assetRes.json().data.id as string;

    const tokRes = await app.inject({
      method: 'POST',
      url: '/api/v1/api-tokens',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { name: 'db-node-01 agent', scope: 'agent', assetId },
    });
    const agentToken = tokRes.json().data.token as string;

    const pushRes = await app.inject({
      method: 'POST',
      url: '/api/v1/metrics/push',
      headers: { authorization: `Bearer ${agentToken}` },
      payload: {
        cpu_pct: 24.5,
        ram_pct: 61.2,
        disks: { '/': 55.0 },
        load1: 0.35,
        uptime_seconds: 86400,
      },
    });
    expect(pushRes.statusCode).toBe(201);

    const listRes = await app.inject({
      method: 'GET',
      url: `/api/v1/assets/${assetId}/metrics?range=24h`,
      cookies: { ioh_session: cookie },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().data).toHaveLength(1);
    expect(listRes.json().data[0].cpuPct).toBe(24.5);
  });

  it('handles backup start/finish webhook, rejects 0-byte as failed, and computes health score', async () => {
    const jobRes = await app.inject({
      method: 'POST',
      url: '/api/v1/backup-jobs',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: {
        jobName: 'pg-nightly',
        expectedScheduleCron: '0 2 * * *',
        timezone: 'Asia/Jakarta',
        graceMinutes: 60,
      },
    });
    expect(jobRes.statusCode).toBe(201);
    const jobId = jobRes.json().data.id as string;

    const tokRes = await app.inject({
      method: 'POST',
      url: '/api/v1/api-tokens',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { name: 'pg-nightly hook', scope: 'backup_webhook', backupJobId: jobId },
    });
    const hookToken = tokRes.json().data.token as string;

    // Start + 0-byte finish -> auto failed
    await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/backup',
      headers: { authorization: `Bearer ${hookToken}` },
      payload: { event: 'start' },
    });
    const zeroFinish = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/backup',
      headers: { authorization: `Bearer ${hookToken}` },
      payload: { event: 'finish', status: 'success', file_size_bytes: 0 },
    });
    expect(zeroFinish.statusCode).toBe(200);
    expect(zeroFinish.json().data.status).toBe('failed');

    // Valid finish + restore test -> score 100
    await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/backup',
      headers: { authorization: `Bearer ${hookToken}` },
      payload: { event: 'finish', status: 'success', file_size_bytes: 1024000, duration_seconds: 12 },
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/backup-jobs/${jobId}/restore-tests`,
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { result: 'ok', durationSeconds: 20, notes: 'Verified on staging' },
    });

    const jobsList = await app.inject({
      method: 'GET',
      url: '/api/v1/backup-jobs',
      cookies: { ioh_session: cookie },
    });
    expect(jobsList.statusCode).toBe(200);
    expect(jobsList.json().data[0].healthScore).toBe(100);
  });

  it('converts alert to incident, auto-resolves alert, searches runbooks, and computes MTTR/MTTD', async () => {
    const assetRes = await app.inject({
      method: 'POST',
      url: '/api/v1/assets',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { hostname: 'core-gw-01', type: 'router' },
    });
    const assetId = assetRes.json().data.id as string;

    // Create runbook with FTS & version
    const rbRes = await app.inject({
      method: 'POST',
      url: '/api/v1/runbooks',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: {
        assetId,
        category: 'network',
        title: 'BGP Flap Recovery',
        contentMarkdown: '## Steps\n1. Check `show bgp summary`\n2. Clear neighbor if stuck.',
        tags: ['bgp', 'router'],
      },
    });
    expect(rbRes.statusCode).toBe(201);
    const rbId = rbRes.json().data.id as string;

    const searchRb = await app.inject({
      method: 'GET',
      url: '/api/v1/runbooks?q=summary',
      cookies: { ioh_session: cookie },
    });
    expect(searchRb.json().data).toHaveLength(1);
    expect(searchRb.json().data[0].id).toBe(rbId);

    const [alert] = await db
      .insert(alerts)
      .values({
        source: 'monitor',
        sourceRefId: 'mon-gw',
        assetId,
        severity: 'critical',
        fingerprint: 'fp-gw-down',
        title: 'Core GW Down',
        detail: {},
        state: 'firing',
        firstFiredAt: new Date(Date.now() - 10 * 60_000),
      })
      .returning();

    const incRes = await app.inject({
      method: 'POST',
      url: '/api/v1/incidents',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: {
        title: 'Core Gateway Outage',
        category: 'network',
        sourceAlertId: alert!.id,
      },
    });
    expect(incRes.statusCode).toBe(201);
    const incId = incRes.json().data.id as string;
    expect(incRes.json().data.assetId).toBe(assetId);

    // Detail includes related runbooks
    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/incidents/${incId}`,
      cookies: { ioh_session: cookie },
    });
    expect(detailRes.json().data.relatedRunbooks).toHaveLength(1);

    // Resolve incident -> auto-resolves linked alert
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/incidents/${incId}`,
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { status: 'resolved', rootCause: 'Fiber cut', resolutionNotes: 'Failover to backup ISP' },
    });

    const [updatedAlert] = await db.select().from(alerts).where(eq(alerts.id, alert!.id));
    expect(updatedAlert?.state).toBe('resolved');

    const metricsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/incidents/metrics?days=30',
      cookies: { ioh_session: cookie },
    });
    expect(metricsRes.statusCode).toBe(200);
    expect(metricsRes.json().data.resolvedIncidents).toBe(1);
    expect(metricsRes.json().data.mttrSeconds).toBeGreaterThan(0);
  });
});
