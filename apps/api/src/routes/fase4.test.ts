import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import * as OTPAuth from 'otpauth';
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

describe('Fase 4 API: Executive Report, QR A4 Grid, Licenses, 2FA TOTP, Security Headers', () => {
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

  it('generates executive PDF/CSV report, QR grid PDF, and protects license keys', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/assets',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { hostname: 'rack-srv-01', type: 'server' },
    });

    const execPdf = await app.inject({
      method: 'GET',
      url: '/api/v1/reports/executive?format=pdf',
      cookies: { ioh_session: cookie },
    });
    expect(execPdf.statusCode).toBe(200);
    expect(execPdf.rawPayload.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(execPdf.headers['content-security-policy']).toBeDefined();

    const qrGrid = await app.inject({
      method: 'GET',
      url: '/api/v1/assets/qr-labels.pdf?cols=3&rows=6',
      cookies: { ioh_session: cookie },
    });
    expect(qrGrid.statusCode).toBe(200);
    expect(qrGrid.rawPayload.subarray(0, 5).toString('utf8')).toBe('%PDF-');

    const licRes = await app.inject({
      method: 'POST',
      url: '/api/v1/licenses',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { name: 'VMware vSphere', vendor: 'Broadcom', licenseKey: 'SECRET-KEY-999', seats: 4 },
    });
    expect(licRes.statusCode).toBe(201);
    const licId = licRes.json().data.id as string;

    const listLic = await app.inject({
      method: 'GET',
      url: '/api/v1/licenses',
      cookies: { ioh_session: cookie },
    });
    expect(JSON.stringify(listLic.json())).not.toContain('SECRET-KEY-999');

    const keyRes = await app.inject({
      method: 'GET',
      url: `/api/v1/licenses/${licId}/key`,
      cookies: { ioh_session: cookie },
    });
    expect(keyRes.statusCode).toBe(200);
    expect(keyRes.json().data.licenseKey).toBe('SECRET-KEY-999');
  });

  it('enrolls, verifies, and enforces 2FA TOTP and recovery codes on login', async () => {
    const setupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/2fa/setup',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
    });
    expect(setupRes.statusCode).toBe(200);
    const { secret, recoveryCodes } = setupRes.json().data as {
      secret: string;
      recoveryCodes: string[];
    };
    expect(recoveryCodes).toHaveLength(8);

    const totp = new OTPAuth.TOTP({
      issuer: 'InfraOps Hub',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(secret),
    });
    const code = totp.generate();

    const verifyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/2fa/verify',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { code },
    });
    expect(verifyRes.statusCode).toBe(200);

    // Login without TOTP -> 401 TOTP_REQUIRED
    const noTotp = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: env.SEED_ADMIN_EMAIL, password: env.SEED_ADMIN_PASSWORD },
    });
    expect(noTotp.statusCode).toBe(401);
    expect(noTotp.json().error.code).toBe('TOTP_REQUIRED');

    // Login with TOTP -> 200
    const withTotp = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: env.SEED_ADMIN_EMAIL, password: env.SEED_ADMIN_PASSWORD, totpCode: code },
    });
    expect(withTotp.statusCode).toBe(200);

    // Login with recovery code -> 200 (and consumed once)
    const withRec = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        email: env.SEED_ADMIN_EMAIL,
        password: env.SEED_ADMIN_PASSWORD,
        recoveryCode: recoveryCodes[0],
      },
    });
    expect(withRec.statusCode).toBe(200);

    const reuseRec = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        email: env.SEED_ADMIN_EMAIL,
        password: env.SEED_ADMIN_PASSWORD,
        recoveryCode: recoveryCodes[0],
      },
    });
    expect(reuseRec.statusCode).toBe(401);
  });
});
