import { describe, expect, it } from 'vitest';
import { buildApp } from './index.js';

describe('GET /healthz', () => {
  it('returns 200 ok', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', app: 'InfraOps Hub' });
  });
});
