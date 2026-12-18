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

describe('Fase 3 API: Firewall Audit, Export, Scan Compare, Log Ingest & Correlation', () => {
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

  it('validates temporary firewall rules, supports review, exports sanitized CSV/PDF, and compares ss/nmap', async () => {
    const assetRes = await app.inject({
      method: 'POST',
      url: '/api/v1/assets',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { hostname: 'edge-fw-01', type: 'server' },
    });
    const assetId = assetRes.json().data.id as string;

    // Temporary without reviewDueDate -> 400
    const badFw = await app.inject({
      method: 'POST',
      url: '/api/v1/firewall-rules',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: {
        assetId,
        portStart: 22,
        sourceCidr: '10.0.0.0/8',
        serviceName: 'SSH',
        justification: 'Temp debug',
        isTemporary: true,
      },
    });
    expect(badFw.statusCode).toBe(400);

    // Valid rule with formula-like justification to test CSV injection sanitization
    const okFw = await app.inject({
      method: 'POST',
      url: '/api/v1/firewall-rules',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: {
        assetId,
        portStart: 443,
        sourceCidr: '0.0.0.0/0',
        serviceName: 'HTTPS',
        justification: '=CMD("calc")',
        isTemporary: true,
        reviewDueDate: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      },
    });
    expect(okFw.statusCode).toBe(201);
    const ruleId = okFw.json().data.id as string;

    // Review extend
    const extRes = await app.inject({
      method: 'POST',
      url: `/api/v1/firewall-rules/${ruleId}/review`,
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: {
        action: 'extend',
        newReviewDueDate: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        note: 'Extended 30d',
      },
    });
    expect(extRes.statusCode).toBe(200);

    // Export CSV -> sanitized with leading '
    const csvRes = await app.inject({
      method: 'GET',
      url: '/api/v1/firewall-rules/export?format=csv',
      cookies: { ioh_session: cookie },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.body).toContain("'=CMD");

    // Export PDF -> %PDF-
    const pdfRes = await app.inject({
      method: 'GET',
      url: '/api/v1/firewall-rules/export?format=pdf',
      cookies: { ioh_session: cookie },
    });
    expect(pdfRes.statusCode).toBe(200);
    expect(pdfRes.rawPayload.subarray(0, 5).toString('utf8')).toBe('%PDF-');

    // Scan compare with ss -tlnp: 443 is recorded, 3306 is unrecorded!
    const scanRes = await app.inject({
      method: 'POST',
      url: '/api/v1/firewall-rules/scan-compare',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: {
        assetId,
        format: 'ss',
        content: [
          'LISTEN 0 128 0.0.0.0:443 0.0.0.0:* users:(("nginx",pid=1,fd=3))',
          'LISTEN 0 128 0.0.0.0:3306 0.0.0.0:* users:(("mysqld",pid=2,fd=4))',
        ].join('\n'),
      },
    });
    expect(scanRes.statusCode).toBe(200);
    expect(scanRes.json().data.matchedCount).toBe(1);
    expect(scanRes.json().data.unrecordedCount).toBe(1);
    expect(scanRes.json().data.unrecorded[0].port).toBe(3306);
  });

  it('ingests batch of 1000 log lines with dedup and correlates port to firewall rules', async () => {
    const assetRes = await app.inject({
      method: 'POST',
      url: '/api/v1/assets',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { hostname: 'web-01', type: 'server' },
    });
    const assetId = assetRes.json().data.id as string;

    const tokRes = await app.inject({
      method: 'POST',
      url: '/api/v1/api-tokens',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { name: 'web-01 logs', scope: 'log_ingest', assetId },
    });
    const logToken = tokRes.json().data.token as string;

    const lines = Array.from({ length: 1000 }, (_, i) => ({
      raw: `10.0.0.5 - - [18/Dec/2026:10:00:00 +0700] "GET /item/${i} HTTP/1.1" 502 100 "-" "curl"`,
      occurred_at: '2026-12-18T10:00:00Z',
    }));

    const ingest1 = await app.inject({
      method: 'POST',
      url: '/api/v1/logs/ingest',
      headers: { authorization: `Bearer ${logToken}` },
      payload: { lines },
    });
    expect(ingest1.statusCode).toBe(201);
    expect(ingest1.json().data.inserted).toBe(1000);

    // Repeat same batch -> all deduped
    const ingest2 = await app.inject({
      method: 'POST',
      url: '/api/v1/logs/ingest',
      headers: { authorization: `Bearer ${logToken}` },
      payload: { lines: lines.slice(0, 10) },
    });
    expect(ingest2.json().data.deduped).toBe(10);

    // Correlate unrecorded port 22
    const corr = await app.inject({
      method: 'GET',
      url: `/api/v1/logs/correlate-firewall?asset_id=${assetId}&port=22`,
      cookies: { ioh_session: cookie },
    });
    expect(corr.statusCode).toBe(200);
    expect(corr.json().data.recorded).toBe(false);
    expect(corr.json().data.finding).toBe('TIDAK ADA RULE TERCATAT');
  });
});
