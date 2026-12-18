import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  alerts,
  apiTokens,
  assets,
  backupJobs,
  backupRuns,
  createDb,
  eq,
  metricSamples,
  migrate,
  sql,
  type Database,
  type DbPool,
} from '@infraops/db';
import { runBackupWatch } from './backup-watch.js';
import { evaluateMetricsAndSilentAgents } from './metrics-watch.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SECRET = Buffer.alloc(32, 6).toString('base64');

describe('Worker Fase 2 Watchers (metrics-watch & backup-watch)', () => {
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
    await db.execute(
      sql`TRUNCATE TABLE backup_runs, backup_jobs, metric_samples, alerts, api_tokens, assets CASCADE`,
    );
  });

  it('detects silent agents and critical disk usage', async () => {
    const [asset] = await db
      .insert(assets)
      .values({ hostname: 'app-01', assetTag: 'IOH-990001', type: 'server' })
      .returning();

    await db.insert(apiTokens).values({
      name: 'app-01 agent',
      tokenHash: 'hash-1',
      scope: 'agent',
      assetId: asset!.id,
    });

    const now = new Date('2026-06-15T10:00:00Z');
    // Sample from 6 minutes ago with 96% disk -> triggers both agent_silent and disk critical
    await db.insert(metricSamples).values({
      assetId: asset!.id,
      cpuPct: 20,
      ramPct: 40,
      diskPct: { '/': 96.5 },
      sampledAt: new Date(now.getTime() - 6 * 60_000),
    });

    await evaluateMetricsAndSilentAgents(db, SECRET, now);

    const fired = await db.select().from(alerts).where(eq(alerts.assetId, asset!.id));
    const titles = fired.map((a) => a.title);
    expect(titles.some((t) => t.includes('Agent tidak melapor'))).toBe(true);
    expect(titles.some((t) => t.includes('Disk penuh'))).toBe(true);
  });

  it('times out stale running backup (>6h) and triggers backup_missed after cron + grace', async () => {
    const [job] = await db
      .insert(backupJobs)
      .values({
        jobName: 'nightly-db',
        expectedScheduleCron: '0 2 * * *',
        timezone: 'Asia/Jakarta',
        graceMinutes: 60,
        isActive: true,
      })
      .returning();

    // 2026-06-15 03:30 Asia/Jakarta = 2026-06-14T20:30:00Z (past 02:00 + 60m grace = 03:00 WIB)
    const now = new Date('2026-06-14T20:30:00Z');
    const [staleRun] = await db
      .insert(backupRuns)
      .values({
        jobId: job!.id,
        status: 'running',
        startedAt: new Date(now.getTime() - 7 * 3_600_000),
      })
      .returning();

    const res = await runBackupWatch(db, SECRET, now);
    expect(res.timedOutRuns).toBe(1);
    expect(res.missedJobs).toBe(1);

    const [updatedRun] = await db.select().from(backupRuns).where(eq(backupRuns.id, staleRun!.id));
    expect(updatedRun?.status).toBe('failed');

    const fired = await db.select().from(alerts);
    expect(fired.some((a) => a.sourceRefId === `backup_missed:${job!.id}`)).toBe(true);
  });
});
