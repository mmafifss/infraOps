import {
  bigint,
  index,
  jsonb,
  pgTable,
  primaryKey,
  real,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { assets } from './itam.js';

export const metricSamples = pgTable(
  'metric_samples',
  {
    id: uuid('id').defaultRandom().notNull(),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
    cpuPct: real('cpu_pct').notNull(),
    ramPct: real('ram_pct').notNull(),
    diskPct: jsonb('disk_pct').$type<Record<string, number>>().notNull().default({}),
    load1: real('load1').notNull().default(0),
    uptimeSeconds: bigint('uptime_seconds', { mode: 'number' }).notNull().default(0),
    sampledAt: timestamp('sampled_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.id, table.sampledAt] }),
    index('metric_samples_asset_sampled_idx').on(table.assetId, table.sampledAt),
  ],
);
