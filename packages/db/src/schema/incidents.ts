import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { alertSeverityEnum, alerts } from './alerting.js';
import { users } from './identity.js';
import { assets } from './itam.js';

export const incidentStatusEnum = pgEnum('incident_status', [
  'open',
  'investigating',
  'mitigated',
  'resolved',
]);

export const incidentEventKindEnum = pgEnum('incident_event_kind', [
  'note',
  'status_change',
  'alert_linked',
]);

export const incidents = pgTable(
  'incidents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    number: serial('number').notNull(),
    assetId: uuid('asset_id').references(() => assets.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    severity: alertSeverityEnum('severity').notNull().default('critical'),
    category: text('category').notNull().default('infrastructure'),
    status: incidentStatusEnum('status').notNull().default('open'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    detectedAt: timestamp('detected_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    rootCause: text('root_cause'),
    resolutionNotes: text('resolution_notes'),
    followUpActions: text('follow_up_actions'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    sourceAlertId: uuid('source_alert_id').references(() => alerts.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('incidents_status_idx').on(table.status),
    index('incidents_asset_idx').on(table.assetId),
  ],
);

export const incidentEvents = pgTable(
  'incident_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    incidentId: uuid('incident_id')
      .notNull()
      .references(() => incidents.id, { onDelete: 'cascade' }),
    kind: incidentEventKindEnum('kind').notNull(),
    body: text('body').notNull(),
    authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('incident_events_incident_idx').on(table.incidentId, table.at)],
);

export const runbooks = pgTable(
  'runbooks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    assetId: uuid('asset_id').references(() => assets.id, { onDelete: 'set null' }),
    category: text('category').notNull().default('general'),
    title: text('title').notNull(),
    contentMarkdown: text('content_markdown').notNull(),
    tags: text('tags').array().notNull().default([]),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('runbooks_asset_idx').on(table.assetId),
    index('runbooks_fts_idx').using(
      'gin',
      sql`to_tsvector('simple', coalesce(${table.title}, '') || ' ' || coalesce(${table.contentMarkdown}, ''))`,
    ),
  ],
);

export const runbookVersions = pgTable(
  'runbook_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    runbookId: uuid('runbook_id')
      .notNull()
      .references(() => runbooks.id, { onDelete: 'cascade' }),
    contentMarkdown: text('content_markdown').notNull(),
    editedBy: uuid('edited_by').references(() => users.id, { onDelete: 'set null' }),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('runbook_versions_runbook_idx').on(table.runbookId, table.at)],
);

export const contacts = pgTable('contacts', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  role: text('role'),
  vendor: text('vendor'),
  phone: text('phone'),
  email: text('email'),
  escalationLevel: integer('escalation_level').notNull().default(1),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
