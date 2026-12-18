import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  alerts,
  createDb,
  eq,
  maintenanceWindows,
  migrate,
  notificationChannels,
  notificationLog,
  sql,
  type Database,
  type DbPool,
} from '@infraops/db';
import { encryptSecret } from '@infraops/shared';
import { processAlertEvent, processAlertReminders } from './alert-engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SECRET = Buffer.alloc(32, 5).toString('base64');

describe('Alert Engine (T-109)', () => {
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
      sql`TRUNCATE TABLE notification_log, alert_routes, notification_channels, alerts, maintenance_windows CASCADE`,
    );
  });

  it('handles firing -> dedup -> resolved and writes notification_log', async () => {
    await db.insert(notificationChannels).values({
      name: 'Test Webhook',
      type: 'webhook',
      configEnc: encryptSecret(
        JSON.stringify({ type: 'webhook', url: 'https://example.com/hook' }),
        SECRET,
      ),
      minSeverity: 'warning',
      isActive: true,
    });

    const sendMock = vi.fn().mockResolvedValue(undefined);
    const t0 = new Date('2026-01-01T10:00:00Z');

    const r1 = await processAlertEvent(
      db,
      SECRET,
      {
        source: 'monitor',
        sourceRefId: 'mon-1',
        severity: 'critical',
        title: 'API Down',
        detail: { error: 'timeout' },
        isProblem: true,
      },
      t0,
      sendMock,
    );
    expect(r1.action).toBe('created');
    expect(sendMock).toHaveBeenCalledTimes(1);

    // Dedup on repeat failure
    const r2 = await processAlertEvent(
      db,
      SECRET,
      {
        source: 'monitor',
        sourceRefId: 'mon-1',
        severity: 'critical',
        title: 'API Down',
        detail: { error: 'timeout' },
        isProblem: true,
      },
      new Date(t0.getTime() + 60_000),
      sendMock,
    );
    expect(r2.action).toBe('deduped');
    expect(sendMock).toHaveBeenCalledTimes(1);

    // Reminder after 65 min
    const sentReminders = await processAlertReminders(
      db,
      SECRET,
      new Date(t0.getTime() + 65 * 60_000),
      sendMock,
    );
    expect(sentReminders).toBe(1);
    expect(sendMock).toHaveBeenCalledTimes(2);

    // Recovery -> resolved
    const r3 = await processAlertEvent(
      db,
      SECRET,
      {
        source: 'monitor',
        sourceRefId: 'mon-1',
        severity: 'critical',
        title: 'API Down',
        detail: {},
        isProblem: false,
      },
      new Date(t0.getTime() + 70 * 60_000),
      sendMock,
    );
    expect(r3.action).toBe('resolved');
    expect(sendMock).toHaveBeenCalledTimes(3);

    const logs = await db.select().from(notificationLog);
    expect(logs).toHaveLength(3);
  });

  it('suppresses alerts during active maintenance window', async () => {
    const now = new Date('2026-01-01T12:00:00Z');
    await db.insert(maintenanceWindows).values({
      name: 'Planned Upgrade',
      startsAt: new Date('2026-01-01T11:30:00Z'),
      endsAt: new Date('2026-01-01T12:30:00Z'),
      scope: 'all',
      suppressAlerts: true,
    });

    const sendMock = vi.fn().mockResolvedValue(undefined);
    const res = await processAlertEvent(
      db,
      SECRET,
      {
        source: 'monitor',
        sourceRefId: 'mon-2',
        severity: 'critical',
        title: 'DB Down',
        detail: {},
        isProblem: true,
      },
      now,
      sendMock,
    );
    expect(res.action).toBe('suppressed');
    expect(sendMock).not.toHaveBeenCalled();

    const [alert] = await db.select().from(alerts).where(eq(alerts.id, res.alertId!));
    expect(alert?.state).toBe('suppressed');
  });
});
