import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { alerts, createDb } from '@infraops/db';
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

describe('Monitoring, Alerts, Channels, Maintenance, Overview & Search', () => {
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

  it('creates monitors, notification channels without leaking secrets, acks alerts, and searches', async () => {
    const assetRes = await app.inject({
      method: 'POST',
      url: '/api/v1/assets',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { hostname: 'edge-api-01', type: 'server' },
    });
    const assetId = assetRes.json().data.id as string;

    const monRes = await app.inject({
      method: 'POST',
      url: '/api/v1/monitors',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: {
        assetId,
        name: 'Edge API Health',
        type: 'http',
        target: 'https://api.internal.local/healthz',
        intervalSeconds: 60,
      },
    });
    expect(monRes.statusCode).toBe(201);
    const monitorId = monRes.json().data.id as string;

    // Channel config must never be returned in GET
    const chRes = await app.inject({
      method: 'POST',
      url: '/api/v1/notification-channels',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: {
        name: 'Ops Telegram',
        minSeverity: 'warning',
        config: { type: 'telegram', botToken: 'SECRET_BOT_TOKEN_123', chatId: '-100999' },
      },
    });
    expect(chRes.statusCode).toBe(201);

    const chList = await app.inject({
      method: 'GET',
      url: '/api/v1/notification-channels',
      cookies: { ioh_session: cookie },
    });
    expect(chList.statusCode).toBe(200);
    expect(JSON.stringify(chList.json())).not.toContain('SECRET_BOT_TOKEN_123');

    // Seed an alert and ack it
    const [alert] = await db
      .insert(alerts)
      .values({
        source: 'monitor',
        sourceRefId: monitorId,
        assetId,
        severity: 'critical',
        fingerprint: 'fp-test-1',
        title: 'Edge API Down',
        detail: {},
        state: 'firing',
      })
      .returning();

    const ackRes = await app.inject({
      method: 'POST',
      url: `/api/v1/alerts/${alert!.id}/ack`,
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
    });
    expect(ackRes.statusCode).toBe(200);
    expect(ackRes.json().data.state).toBe('acknowledged');

    // Overview & Quick Search
    const ov = await app.inject({
      method: 'GET',
      url: '/api/v1/overview',
      cookies: { ioh_session: cookie },
    });
    expect(ov.statusCode).toBe(200);
    expect(ov.json().data.monitorsTotal).toBe(1);
    expect(ov.json().data.activeAlertsCount).toBe(1);

    const search = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=edge',
      cookies: { ioh_session: cookie },
    });
    expect(search.statusCode).toBe(200);
    expect(search.json().data.assets).toHaveLength(1);
    expect(search.json().data.monitors).toHaveLength(1);
  });
});
