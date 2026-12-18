import {
  boolean,
  date,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './identity.js';
import { assets } from './itam.js';

export const monitorTypeEnum = pgEnum('monitor_type', ['http', 'ping', 'tcp', 'ssl']);
export const monitorStateEnum = pgEnum('monitor_state', ['up', 'down', 'degraded', 'unknown']);
export const checkStatusEnum = pgEnum('check_status', ['up', 'down', 'degraded']);
export const maintenanceScopeEnum = pgEnum('maintenance_scope', ['all', 'asset', 'monitor']);

export const monitors = pgTable(
  'monitors',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    assetId: uuid('asset_id').references(() => assets.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    type: monitorTypeEnum('type').notNull(),
    target: text('target').notNull(),
    port: integer('port'),
    expectedStatus: text('expected_status').notNull().default('200-399'),
    keyword: text('keyword'),
    intervalSeconds: integer('interval_seconds').notNull().default(60),
    timeoutMs: integer('timeout_ms').notNull().default(5000),
    failureThreshold: integer('failure_threshold').notNull().default(3),
    recoveryThreshold: integer('recovery_threshold').notNull().default(2),
    degradedLatencyMs: integer('degraded_latency_ms'),
    isActive: boolean('is_active').notNull().default(true),
    sslExpiryDate: timestamp('ssl_expiry_date', { withTimezone: true }),
    sslWarnDays: integer('ssl_warn_days').array().notNull().default([30, 14, 7, 3, 1]),
    currentState: monitorStateEnum('current_state').notNull().default('unknown'),
    stateSince: timestamp('state_since', { withTimezone: true }).notNull().defaultNow(),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    consecutiveSuccesses: integer('consecutive_successes').notNull().default(0),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }).notNull().defaultNow(),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('monitors_due_idx').on(table.isActive, table.nextRunAt),
    index('monitors_asset_id_idx').on(table.assetId),
  ],
);

export const monitorChecks = pgTable(
  'monitor_checks',
  {
    id: uuid('id').defaultRandom().notNull(),
    monitorId: uuid('monitor_id')
      .notNull()
      .references(() => monitors.id, { onDelete: 'cascade' }),
    status: checkStatusEnum('status').notNull(),
    latencyMs: integer('latency_ms').notNull().default(0),
    statusCode: integer('status_code'),
    error: text('error'),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.id, table.checkedAt] }),
    index('monitor_checks_monitor_checked_idx').on(table.monitorId, table.checkedAt),
  ],
);

export const monitorDailyStats = pgTable(
  'monitor_daily_stats',
  {
    monitorId: uuid('monitor_id')
      .notNull()
      .references(() => monitors.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    checksTotal: integer('checks_total').notNull().default(0),
    checksUp: integer('checks_up').notNull().default(0),
    avgLatencyMs: real('avg_latency_ms').notNull().default(0),
    p95LatencyMs: real('p95_latency_ms').notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.monitorId, table.day] })],
);

export const maintenanceWindows = pgTable(
  'maintenance_windows',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    scope: maintenanceScopeEnum('scope').notNull().default('all'),
    assetId: uuid('asset_id').references(() => assets.id, { onDelete: 'cascade' }),
    monitorId: uuid('monitor_id').references(() => monitors.id, { onDelete: 'cascade' }),
    suppressAlerts: boolean('suppress_alerts').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('maintenance_windows_active_idx').on(table.startsAt, table.endsAt)],
);
