import { sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './identity.js';
import { assets } from './itam.js';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

export const alertSourceEnum = pgEnum('alert_source', [
  'monitor',
  'ssl',
  'metric',
  'backup',
  'log_rule',
  'firewall_review',
  'capacity_forecast',
  'eol',
  'cron',
  'action_item',
  'oncall_gap',
  'config_changed',
  'discovery',
  'warranty',
  'license',
  'maintenance_task',
  'doc_review',
]);

export const alertSeverityEnum = pgEnum('alert_severity', ['critical', 'warning', 'info']);

export const alertStateEnum = pgEnum('alert_state', [
  'firing',
  'acknowledged',
  'resolved',
  'suppressed',
]);

export const notificationChannelTypeEnum = pgEnum('notification_channel_type', [
  'telegram',
  'discord',
  'email',
  'webhook',
  'whatsapp_fonnte',
]);

export const notificationKindEnum = pgEnum('notification_kind', [
  'firing',
  'reminder',
  'resolved',
]);

export const notificationStatusEnum = pgEnum('notification_status', ['sent', 'failed']);

export const alerts = pgTable(
  'alerts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    source: alertSourceEnum('source').notNull(),
    sourceRefId: text('source_ref_id').notNull(),
    assetId: uuid('asset_id').references(() => assets.id, { onDelete: 'set null' }),
    severity: alertSeverityEnum('severity').notNull().default('critical'),
    fingerprint: text('fingerprint').notNull(),
    title: text('title').notNull(),
    detail: jsonb('detail').notNull().default({}),
    state: alertStateEnum('state').notNull().default('firing'),
    firstFiredAt: timestamp('first_fired_at', { withTimezone: true }).notNull().defaultNow(),
    lastFiredAt: timestamp('last_fired_at', { withTimezone: true }).notNull().defaultNow(),
    lastRemindedAt: timestamp('last_reminded_at', { withTimezone: true }),
    reminderCount: integer('reminder_count').notNull().default(0),
    acknowledgedBy: uuid('acknowledged_by').references(() => users.id, { onDelete: 'set null' }),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    incidentId: uuid('incident_id'),
    escalationPolicyId: uuid('escalation_policy_id'),
    escalationStep: integer('escalation_step').notNull().default(0),
    nextEscalationAt: timestamp('next_escalation_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('alerts_open_fingerprint_uniq')
      .on(table.fingerprint)
      .where(sql`${table.state} IN ('firing', 'acknowledged', 'suppressed')`),
    index('alerts_state_idx').on(table.state),
    index('alerts_asset_idx').on(table.assetId),
  ],
);

export const notificationChannels = pgTable('notification_channels', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  type: notificationChannelTypeEnum('type').notNull(),
  configEnc: bytea('config_enc').notNull(),
  minSeverity: alertSeverityEnum('min_severity').notNull().default('warning'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const notificationLog = pgTable(
  'notification_log',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    alertId: uuid('alert_id')
      .notNull()
      .references(() => alerts.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => notificationChannels.id, { onDelete: 'cascade' }),
    kind: notificationKindEnum('kind').notNull(),
    status: notificationStatusEnum('status').notNull(),
    escalationStep: integer('escalation_step'),
    error: text('error'),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('notification_log_alert_idx').on(table.alertId)],
);

export const alertRoutes = pgTable('alert_routes', {
  id: uuid('id').defaultRandom().primaryKey(),
  match: jsonb('match').notNull().default({}),
  channelId: uuid('channel_id')
    .notNull()
    .references(() => notificationChannels.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
