import {
  boolean,
  customType,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { alertSeverityEnum } from './alerting.js';
import { users } from './identity.js';
import { assets } from './itam.js';

const inet = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'inet';
  },
});

const cidr = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'cidr';
  },
});

export const firewallRuleStatusEnum = pgEnum('firewall_rule_status', [
  'active',
  'review_due',
  'expired',
  'closed',
]);

export const firewallRuleActionEnum = pgEnum('firewall_rule_action', [
  'created',
  'extended',
  'approved',
  'closed',
  'edited',
]);

export const logSourceEnum = pgEnum('log_source', [
  'nginx',
  'apache',
  'ssh',
  'firewall',
  'syslog',
  'other',
]);

export const logEventTypeEnum = pgEnum('log_event_type', [
  'http_5xx',
  'http_4xx_burst',
  'brute_force',
  'port_scan',
  'other',
]);

export const logGroupByEnum = pgEnum('log_group_by', ['asset', 'source_ip']);

export const firewallRules = pgTable(
  'firewall_rules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
    portStart: integer('port_start').notNull(),
    portEnd: integer('port_end').notNull(),
    protocol: text('protocol').notNull().default('tcp'),
    direction: text('direction').notNull().default('inbound'),
    sourceCidr: cidr('source_cidr').notNull(),
    serviceName: text('service_name').notNull(),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    justification: text('justification').notNull(),
    isTemporary: boolean('is_temporary').notNull().default(false),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    reviewDueDate: timestamp('review_due_date', { withTimezone: true }),
    status: firewallRuleStatusEnum('status').notNull().default('active'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('firewall_rules_asset_idx').on(table.assetId),
    index('firewall_rules_status_due_idx').on(table.status, table.reviewDueDate),
  ],
);

export const firewallRuleHistory = pgTable(
  'firewall_rule_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => firewallRules.id, { onDelete: 'cascade' }),
    action: firewallRuleActionEnum('action').notNull(),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    note: text('note'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('firewall_rule_history_rule_idx').on(table.ruleId, table.at)],
);

export const logEvents = pgTable(
  'log_events',
  {
    id: uuid('id').defaultRandom().notNull(),
    assetId: uuid('asset_id').references(() => assets.id, { onDelete: 'set null' }),
    source: logSourceEnum('source').notNull().default('other'),
    level: text('level').notNull().default('info'),
    eventType: logEventTypeEnum('event_type').notNull().default('other'),
    sourceIp: inet('source_ip'),
    destPort: integer('dest_port'),
    statusCode: integer('status_code'),
    message: text('message').notNull(),
    dedupHash: text('dedup_hash'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.id, table.occurredAt] }),
    index('log_events_asset_occurred_idx').on(table.assetId, table.occurredAt),
    index('log_events_type_ip_idx').on(table.eventType, table.sourceIp, table.occurredAt),
    index('log_events_dedup_idx').on(table.dedupHash),
  ],
);

export const logHourlyStats = pgTable(
  'log_hourly_stats',
  {
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
    hour: timestamp('hour', { withTimezone: true }).notNull(),
    eventType: logEventTypeEnum('event_type').notNull(),
    count: integer('count').notNull().default(0),
    distinctIps: integer('distinct_ips').notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.assetId, table.hour, table.eventType] })],
);

export const logRules = pgTable('log_rules', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  eventType: logEventTypeEnum('event_type').notNull(),
  windowSeconds: integer('window_seconds').notNull(),
  threshold: integer('threshold').notNull(),
  groupBy: logGroupByEnum('group_by').notNull().default('source_ip'),
  severity: alertSeverityEnum('severity').notNull().default('warning'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
