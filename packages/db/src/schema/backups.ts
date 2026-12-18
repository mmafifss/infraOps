import {
  bigint,
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './identity.js';
import { assets } from './itam.js';

export const backupRunStatusEnum = pgEnum('backup_run_status', ['running', 'success', 'failed']);
export const restoreTestResultEnum = pgEnum('restore_test_result', ['ok', 'failed']);

export const backupJobs = pgTable(
  'backup_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    assetId: uuid('asset_id').references(() => assets.id, { onDelete: 'set null' }),
    jobName: text('job_name').notNull(),
    expectedScheduleCron: text('expected_schedule_cron').notNull(),
    timezone: text('timezone').notNull().default('Asia/Jakarta'),
    graceMinutes: integer('grace_minutes').notNull().default(60),
    minSizeBytes: bigint('min_size_bytes', { mode: 'number' }),
    maxSizeBytes: bigint('max_size_bytes', { mode: 'number' }),
    sizeDeviationPct: integer('size_deviation_pct').notNull().default(50),
    retentionNote: text('retention_note'),
    isActive: boolean('is_active').notNull().default(true),
    lastExpectedAt: timestamp('last_expected_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('backup_jobs_asset_idx').on(table.assetId)],
);

export const backupRuns = pgTable(
  'backup_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => backupJobs.id, { onDelete: 'cascade' }),
    status: backupRunStatusEnum('status').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    fileSizeBytes: bigint('file_size_bytes', { mode: 'number' }),
    durationSeconds: integer('duration_seconds'),
    checksum: text('checksum'),
    errorMessage: text('error_message'),
    reportedAt: timestamp('reported_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('backup_runs_job_reported_idx').on(table.jobId, table.reportedAt)],
);

export const restoreTests = pgTable(
  'restore_tests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => backupJobs.id, { onDelete: 'cascade' }),
    testedAt: timestamp('tested_at', { withTimezone: true }).notNull().defaultNow(),
    testedBy: uuid('tested_by').references(() => users.id, { onDelete: 'set null' }),
    result: restoreTestResultEnum('result').notNull(),
    durationSeconds: integer('duration_seconds'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('restore_tests_job_idx').on(table.jobId, table.testedAt)],
);
