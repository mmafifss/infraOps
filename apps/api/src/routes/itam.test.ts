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

describe('ITAM & IPAM: Assets, QR, Subnets, IP Addresses, CSV Import', () => {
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

  it('creates asset with auto tag, downloads QR svg/png, and soft-deletes', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/assets',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { hostname: 'prod-app-01', type: 'server', location: 'DC-JKT' },
    });
    expect(createRes.statusCode).toBe(201);
    const asset = createRes.json().data;
    expect(asset.assetTag).toMatch(/^IOH-\d{6}$/);

    const qrSvg = await app.inject({
      method: 'GET',
      url: `/api/v1/assets/${asset.id}/qr?format=svg`,
      cookies: { ioh_session: cookie },
    });
    expect(qrSvg.statusCode).toBe(200);
    expect(qrSvg.headers['content-type']).toContain('image/svg+xml');
    expect(qrSvg.body).toContain('<svg');

    const qrPng = await app.inject({
      method: 'GET',
      url: `/api/v1/assets/${asset.id}/qr?format=png`,
      cookies: { ioh_session: cookie },
    });
    expect(qrPng.statusCode).toBe(200);
    expect(qrPng.headers['content-type']).toContain('image/png');

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/assets/${asset.id}`,
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
    });
    expect(delRes.statusCode).toBe(200);

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/assets',
      cookies: { ioh_session: cookie },
    });
    expect(listRes.json().data).toHaveLength(0);
  });

  it('validates IP in subnet CIDR, rejects duplicates, and computes utilization', async () => {
    const subRes = await app.inject({
      method: 'POST',
      url: '/api/v1/subnets',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { name: 'Prod LAN', cidr: '10.20.0.0/29', site: 'JKT', gateway: '10.20.0.1' },
    });
    expect(subRes.statusCode).toBe(201);
    const subnetId = subRes.json().data.id as string;

    // Outside CIDR -> 400
    const badIp = await app.inject({
      method: 'POST',
      url: '/api/v1/ip-addresses',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { subnetId, ipAddress: '10.20.1.5', status: 'used' },
    });
    expect(badIp.statusCode).toBe(400);
    expect(badIp.json().error.code).toBe('IP_OUT_OF_SUBNET');

    // Valid IP -> 201
    const okIp = await app.inject({
      method: 'POST',
      url: '/api/v1/ip-addresses',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { subnetId, ipAddress: '10.20.0.2', status: 'used' },
    });
    expect(okIp.statusCode).toBe(201);

    // Duplicate IP in same subnet -> 409
    const dupIp = await app.inject({
      method: 'POST',
      url: '/api/v1/ip-addresses',
      cookies: { ioh_session: cookie },
      headers: { 'x-csrf-token': csrf },
      payload: { subnetId, ipAddress: '10.20.0.2', status: 'reserved' },
    });
    expect(dupIp.statusCode).toBe(409);
    expect(dupIp.json().error.code).toBe('DUPLICATE_IP');

    const subnetsList = await app.inject({
      method: 'GET',
      url: '/api/v1/subnets',
      cookies: { ioh_session: cookie },
    });
    expect(subnetsList.json().data[0].assignedCount).toBe(1);
    expect(subnetsList.json().data[0].capacity).toBe(6);

    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/subnets/${subnetId}`,
      cookies: { ioh_session: cookie },
    });
    expect(detail.json().data.ipMap).toHaveLength(6);
  });

  it('supports CSV import dry-run error reporting and commit', async () => {
    const boundary = '----InfraOpsBoundary';
    const badCsv = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="file"; filename="assets.csv"',
      'Content-Type: text/csv',
      '',
      'hostname,type,status',
      'valid-node,server,active',
      ',invalid_type,active',
      `--${boundary}--`,
      '',
    ].join('\r\n');

    const dryRunRes = await app.inject({
      method: 'POST',
      url: '/api/v1/assets/import?dry_run=true',
      cookies: { ioh_session: cookie },
      headers: {
        'x-csrf-token': csrf,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: badCsv,
    });
    expect(dryRunRes.statusCode).toBe(200);
    expect(dryRunRes.json().data.valid_count).toBe(1);
    expect(dryRunRes.json().data.invalid_count).toBe(1);
    expect(dryRunRes.json().data.invalid_rows[0].row).toBe(3);

    const goodCsv = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="file"; filename="assets.csv"',
      'Content-Type: text/csv',
      '',
      'hostname,type,status,location',
      'csv-srv-01,server,active,Rack-B1',
      'csv-vm-01,vm,spare,Cluster-1',
      `--${boundary}--`,
      '',
    ].join('\r\n');

    const commitRes = await app.inject({
      method: 'POST',
      url: '/api/v1/assets/import?dry_run=false',
      cookies: { ioh_session: cookie },
      headers: {
        'x-csrf-token': csrf,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: goodCsv,
    });
    expect(commitRes.statusCode).toBe(200);
    expect(commitRes.json().data.inserted).toBe(2);
  });
});
