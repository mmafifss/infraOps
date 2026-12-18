import {
  customType,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './identity.js';
import { assets } from './itam.js';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

export const licenses = pgTable(
  'licenses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    assetId: uuid('asset_id').references(() => assets.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    vendor: text('vendor'),
    licenseKeyEnc: bytea('license_key_enc'),
    seats: integer('seats').notNull().default(1),
    expiryDate: timestamp('expiry_date', { withTimezone: true }),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('licenses_expiry_idx').on(table.expiryDate)],
);

export const maintenanceTasks = pgTable(
  'maintenance_tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    recurrenceCron: text('recurrence_cron'),
    nextDueAt: timestamp('next_due_at', { withTimezone: true }).notNull(),
    lastDoneAt: timestamp('last_done_at', { withTimezone: true }),
    assigneeId: uuid('assignee_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('maintenance_tasks_due_idx').on(table.nextDueAt)],
);
