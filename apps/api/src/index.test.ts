import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { createTestDb } from './test/setup-db.js';

describe('Health & OpenAPI endpoints', () => {
  it('returns 200 on /healthz and /readyz and exposes OpenAPI at /api/docs/json', async () => {
    const { db, pool, env } = await createTestDb();
    try {
      const { app } = await buildApp({ db, env });

      const health = await app.inject({ method: 'GET', url: '/healthz' });
      expect(health.statusCode).toBe(200);
      expect(health.json()).toEqual({ status: 'ok', app: 'InfraOps Hub' });

      const ready = await app.inject({ method: 'GET', url: '/readyz' });
      expect(ready.statusCode).toBe(200);
      expect(ready.json().status).toBe('ready');
      expect(ready.json().db).toBe('ok');

      const docs = await app.inject({ method: 'GET', url: '/api/docs/json' });
      expect(docs.statusCode).toBe(200);
      expect(docs.json().openapi).toBeDefined();

      await app.close();
    } finally {
      await pool.end();
    }
  });
});
