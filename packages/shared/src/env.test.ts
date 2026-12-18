import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.js';

describe('parseEnv', () => {
  it('parses valid minimal env with defaults', () => {
    const env = parseEnv({
      DATABASE_URL: 'postgresql://infraops:infraops@localhost:5432/infraops',
      APP_SECRET_KEY: '0123456789abcdef0123456789abcdef0123456789ab',
    });
    expect(env.PORT).toBe(3000);
    expect(env.DEFAULT_TIMEZONE).toBe('Asia/Jakarta');
    expect(env.WORKER_CONCURRENCY).toBe(20);
  });

  it('throws when DATABASE_URL is missing', () => {
    expect(() =>
      parseEnv({
        APP_SECRET_KEY: '0123456789abcdef0123456789abcdef0123456789ab',
      }),
    ).toThrow(/DATABASE_URL/);
  });

  it('throws when APP_SECRET_KEY is too short', () => {
    expect(() =>
      parseEnv({
        DATABASE_URL: 'postgresql://localhost/db',
        APP_SECRET_KEY: 'short',
      }),
    ).toThrow(/APP_SECRET_KEY/);
  });
});
