import {
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  serial,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './identity.js';
import { incidents } from './incidents.js';
import { assets } from './itam.js';

export const capacityMetricEnum = pgEnum('capacity_metric', ['disk', 'ram', 'cpu']);
export const lifecycleKindEnum = pgEnum('lifecycle_kind', [
  'os_eol',
  'os_eol_soon',
  'warranty_expired',
]);
export const lifecycleStateEnum = pgEnum('lifecycle_state', [
  'open',
  'accepted_risk',
  'resolved',
]);

export const cronRunStatusEnum = pgEnum('cron_run_status', ['running', 'success', 'failed']);

export const changeTypeEnum = pgEnum('change_type', ['standard', 'normal', 'emergency']);
export const changeRiskEnum = pgEnum('change_risk', ['low', 'medium', 'high']);
export const changeStatusEnum = pgEnum('change_status', [
  'draft',
  'approved',
  'in_progress',
  'completed',
  'failed',
  'rolled_back',
  'cancelled',
]);

export const postmortemStatusEnum = pgEnum('postmortem_status', ['draft', 'published']);
export const actionPriorityEnum = pgEnum('action_priority', ['low', 'medium', 'high']);
export const actionStatusEnum = pgEnum('action_status', [
  'open',
  'in_progress',
  'done',
  'wont_do',
]);

// 5A — Capacity & Lifecycle
export const capacityForecasts = pgTable(
  'capacity_forecasts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
    metric: capacityMetricEnum('metric').notNull(),
    mount: text('mount').notNull().default(''),
    slopePerDay: real('slope_per_day').notNull().default(0),
    rSquared: real('r_squared').notNull().default(0),
    projectedFullAt: timestamp('projected_full_at', { withTimezone: true }),
    computedAt: timestamp('computed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('capacity_forecasts_asset_metric_mount_uniq').on(
      table.assetId,
      table.metric,
      table.mount,
    ),
  ],
);

export const eolProducts = pgTable('eol_products', {
  id: uuid('id').defaultRandom().primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
});

export const eolCycles = pgTable(
  'eol_cycles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => eolProducts.id, { onDelete: 'cascade' }),
    cycle: text('cycle').notNull(),
    releaseDate: timestamp('release_date', { withTimezone: true }),
    eolDate: timestamp('eol_date', { withTimezone: true }),
    lts: boolean('lts').notNull().default(false),
    latestVersion: text('latest_version'),
  },
  (table) => [unique('eol_cycles_product_cycle_uniq').on(table.productId, table.cycle)],
);

export const lifecycleFindings = pgTable(
  'lifecycle_findings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
    kind: lifecycleKindEnum('kind').notNull(),
    eolDate: timestamp('eol_date', { withTimezone: true }),
    state: lifecycleStateEnum('state').notNull().default('open'),
    acceptedBy: uuid('accepted_by').references(() => users.id, { onDelete: 'set null' }),
    acceptedReason: text('accepted_reason'),
    detectedAt: timestamp('detected_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('lifecycle_findings_asset_idx').on(table.assetId)],
);

// 5B — Cron Generik, Change & Postmortem
export const cronMonitors = pgTable('cron_monitors', {
  id: uuid('id').defaultRandom().primaryKey(),
  assetId: uuid('asset_id').references(() => assets.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  scheduleCron: text('schedule_cron').notNull(),
  timezone: text('timezone').notNull().default('Asia/Jakarta'),
  graceMinutes: integer('grace_minutes').notNull().default(30),
  maxDurationSeconds: integer('max_duration_seconds').notNull().default(3600),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const cronRuns = pgTable(
  'cron_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    monitorId: uuid('monitor_id')
      .notNull()
      .references(() => cronMonitors.id, { onDelete: 'cascade' }),
    status: cronRunStatusEnum('status').notNull(),
    exitCode: integer('exit_code'),
    outputTail: text('output_tail'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    reportedAt: timestamp('reported_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('cron_runs_monitor_idx').on(table.monitorId, table.reportedAt)],
);

export const changes = pgTable(
  'changes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    number: serial('number').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    assetId: uuid('asset_id').references(() => assets.id, { onDelete: 'set null' }),
    serviceId: uuid('service_id'),
    type: changeTypeEnum('type').notNull().default('normal'),
    risk: changeRiskEnum('risk').notNull().default('low'),
    plannedStart: timestamp('planned_start', { withTimezone: true }).notNull(),
    plannedEnd: timestamp('planned_end', { withTimezone: true }).notNull(),
    actualStart: timestamp('actual_start', { withTimezone: true }),
    actualEnd: timestamp('actual_end', { withTimezone: true }),
    rollbackPlan: text('rollback_plan').notNull(),
    status: changeStatusEnum('status').notNull().default('draft'),
    needsReview: boolean('needs_review').notNull().default(false),
    requestedBy: uuid('requested_by').references(() => users.id, { onDelete: 'set null' }),
    approvedBy: uuid('approved_by').references(() => users.id, { onDelete: 'set null' }),
    outcomeNotes: text('outcome_notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('changes_status_idx').on(table.status)],
);

export const changeAssets = pgTable(
  'change_assets',
  {
    changeId: uuid('change_id')
      .notNull()
      .references(() => changes.id, { onDelete: 'cascade' }),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.changeId, table.assetId] })],
);

export const postmortems = pgTable('postmortems', {
  id: uuid('id').defaultRandom().primaryKey(),
  incidentId: uuid('incident_id')
    .notNull()
    .unique()
    .references(() => incidents.id, { onDelete: 'cascade' }),
  summary: text('summary').notNull(),
  impact: text('impact').notNull(),
  timelineMd: text('timeline_md').notNull(),
  rootCause: text('root_cause').notNull(),
  whatWentWell: text('what_went_well').notNull().default(''),
  whatWentWrong: text('what_went_wrong').notNull().default(''),
  lessons: text('lessons').notNull().default(''),
  status: postmortemStatusEnum('status').notNull().default('draft'),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const actionItems = pgTable(
  'action_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    postmortemId: uuid('postmortem_id').references(() => postmortems.id, { onDelete: 'cascade' }),
    incidentId: uuid('incident_id').references(() => incidents.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
    dueDate: timestamp('due_date', { withTimezone: true }).notNull(),
    priority: actionPriorityEnum('priority').notNull().default('medium'),
    status: actionStatusEnum('status').notNull().default('open'),
    doneAt: timestamp('done_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('action_items_owner_status_idx').on(table.ownerId, table.status)],
);
