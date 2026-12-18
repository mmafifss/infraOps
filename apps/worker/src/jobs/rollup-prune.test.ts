import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createDb,
  ensureDailyPartitions,
  listPartitions,
  migrate,
  monitorChecks,
  monitorDailyStats,
  monitors,
  sql,
  type Database,
  type DbPool,
} from '@infraops/db';
import { runRollupAndPrune } from './rollup-prune.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('Daily Rollup & Partition Prune (T-105 & T-113)', () => {
  let db: Database;
  let pool: DbPool;

  beforeAll(async () => {
    const dbUrl =
      process.env.TEST_DATABASE_URL ??
      (process.env.CI ? process.env.DATABASE_URL : undefined) ??
      'postgresql://infraops:infraops@localhost:5433/infraops_test';
    const conn = createDb(dbUrl);
    db = conn.db;
    pool = conn.pool;
    await migrate(db, {
      migrationsFolder: path.resolve(__dirname, '../../../../packages/db/drizzle'),
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await db.execute(sql`TRUNCATE TABLE monitor_daily_stats, monitor_checks, monitors CASCADE`);
  });

  it('creates 7-day future partitions, computes rollup before dropping old partition', async () => {
    const now = new Date('2026-06-15T03:00:00Z');
    const created = await ensureDailyPartitions(db, 'monitor_checks', 7, now);
    expect(created.length).toBeGreaterThanOrEqual(8);

    const oldDay = new Date('2026-05-01T10:00:00Z');
    await ensureDailyPartitions(db, 'monitor_checks', 0, oldDay);

    const [mon] = await db
      .insert(monitors)
      .values({
        name: 'Web Test',
        type: 'http',
        target: 'https://example.com',
      })
      .returning();

    await db.insert(monitorChecks).values([
      { monitorId: mon!.id, status: 'up', latencyMs: 20, checkedAt: oldDay },
      { monitorId: mon!.id, status: 'down', latencyMs: 0, checkedAt: oldDay },
    ]);

    const res = await runRollupAndPrune(db, 30, now);
    expect(res.droppedPartitions).toContain('monitor_checks_p_2026_05_01');

    const stats = await db.select().from(monitorDailyStats);
    expect(stats).toHaveLength(1);
    expect(stats[0]?.checksTotal).toBe(2);
    expect(stats[0]?.checksUp).toBe(1);

    const remainingParts = await listPartitions(db, 'monitor_checks');
    expect(remainingParts).not.toContain('monitor_checks_p_2026_05_01');
  });
});
