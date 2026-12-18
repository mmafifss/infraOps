import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  alerts,
  assets,
  createDb,
  eq,
  firewallRules,
  logEvents,
  logRules,
  migrate,
  sql,
  type Database,
  type DbPool,
} from '@infraops/db';
import { runFirewallReviewJob } from './firewall-review.js';
import { evaluateLogRules } from './log-rules-watch.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SECRET = Buffer.alloc(32, 8).toString('base64');

describe('Worker Fase 3 Security Watchers (firewall-review & log-rules)', () => {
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
      sql`TRUNCATE TABLE log_rules, log_events, firewall_rules, alerts, assets CASCADE`,
    );
  });

  it('transitions firewall rules to review_due and expired and fires alerts', async () => {
    const [asset] = await db
      .insert(assets)
      .values({ hostname: 'fw-node-01', assetTag: 'IOH-990010', type: 'server' })
      .returning();

    const now = new Date('2026-06-15T10:00:00Z');
    const [dueSoon] = await db
      .insert(firewallRules)
      .values({
        assetId: asset!.id,
        portStart: 22,
        portEnd: 22,
        sourceCidr: '10.0.0.0/8',
        serviceName: 'SSH',
        justification: 'Temp',
        isTemporary: true,
        reviewDueDate: new Date(now.getTime() + 5 * 86_400_000),
      })
      .returning();

    const [expiredRule] = await db
      .insert(firewallRules)
      .values({
        assetId: asset!.id,
        portStart: 3306,
        portEnd: 3306,
        sourceCidr: '10.0.0.0/8',
        serviceName: 'MySQL',
        justification: 'Temp',
        isTemporary: true,
        reviewDueDate: new Date(now.getTime() - 86_400_000),
      })
      .returning();

    const res = await runFirewallReviewJob(db, SECRET, now);
    expect(res.reviewDueCount).toBe(1);
    expect(res.expiredCount).toBe(1);

    const [r1] = await db.select().from(firewallRules).where(eq(firewallRules.id, dueSoon!.id));
    const [r2] = await db.select().from(firewallRules).where(eq(firewallRules.id, expiredRule!.id));
    expect(r1?.status).toBe('review_due');
    expect(r2?.status).toBe('expired');
  });

  it('fires security alert when 10 failed SSH logins occur within 5 minutes from same IP', async () => {
    const [asset] = await db
      .insert(assets)
      .values({ hostname: 'ssh-bastion', assetTag: 'IOH-990011', type: 'server' })
      .returning();

    await db.insert(logRules).values({
      name: 'SSH Brute Force',
      eventType: 'brute_force',
      windowSeconds: 300,
      threshold: 10,
      groupBy: 'source_ip',
      severity: 'critical',
      isActive: true,
    });

    const now = new Date('2026-06-15T10:00:00Z');
    await db.insert(logEvents).values(
      Array.from({ length: 10 }, (_, i) => ({
        assetId: asset!.id,
        source: 'ssh' as const,
        level: 'warn',
        eventType: 'brute_force' as const,
        sourceIp: '203.0.113.99',
        destPort: 22,
        message: `Failed password #${i}`,
        occurredAt: new Date(now.getTime() - i * 10_000),
      })),
    );

    const triggered = await evaluateLogRules(db, SECRET, now);
    expect(triggered).toBe(1);

    const fired = await db.select().from(alerts);
    expect(fired).toHaveLength(1);
    expect(fired[0]?.source).toBe('log_rule');
    expect(fired[0]?.title).toContain('203.0.113.99');
  });
});
