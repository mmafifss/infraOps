import { sql } from 'drizzle-orm';
import type { Database } from './index.js';

const ALLOWED_PARTITION_TABLES = new Set(['monitor_checks', 'metric_samples', 'log_events']);

function formatDayUtc(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function partitionNameForDate(tableName: string, d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${tableName}_p_${y}_${m}_${day}`;
}

export async function ensureDailyPartitions(
  db: Database,
  tableName: string,
  daysAhead = 7,
  baseDate = new Date(),
): Promise<string[]> {
  if (!ALLOWED_PARTITION_TABLES.has(tableName)) {
    throw new Error(`Invalid partitioned table: ${tableName}`);
  }

  const created: string[] = [];
  const startUtc = new Date(
    Date.UTC(baseDate.getUTCFullYear(), baseDate.getUTCMonth(), baseDate.getUTCDate()),
  );

  for (let i = -1; i <= daysAhead; i++) {
    const dayStart = new Date(startUtc.getTime() + i * 86_400_000);
    const dayEnd = new Date(dayStart.getTime() + 86_400_000);
    const pName = partitionNameForDate(tableName, dayStart);
    const fromIso = `${formatDayUtc(dayStart)}T00:00:00Z`;
    const toIso = `${formatDayUtc(dayEnd)}T00:00:00Z`;

    await db.execute(
      sql.raw(
        `CREATE TABLE IF NOT EXISTS "${pName}" PARTITION OF "${tableName}" FOR VALUES FROM ('${fromIso}') TO ('${toIso}')`,
      ),
    );
    created.push(pName);
  }
  return created;
}

export async function listPartitions(db: Database, tableName: string): Promise<string[]> {
  if (!ALLOWED_PARTITION_TABLES.has(tableName)) {
    throw new Error(`Invalid partitioned table: ${tableName}`);
  }
  const res = await db.execute(sql`
    SELECT c.relname AS name
    FROM pg_inherits i
    JOIN pg_class p ON p.oid = i.inhparent
    JOIN pg_class c ON c.oid = i.inhrelid
    WHERE p.relname = ${tableName}
    ORDER BY c.relname ASC
  `);
  return res.rows.map((r) => String((r as { name: string }).name));
}

export async function dropPartitionsOlderThan(
  db: Database,
  tableName: string,
  cutoffDate: Date,
): Promise<string[]> {
  if (!ALLOWED_PARTITION_TABLES.has(tableName)) {
    throw new Error(`Invalid partitioned table: ${tableName}`);
  }
  const cutoffStr = `${cutoffDate.getUTCFullYear()}_${String(cutoffDate.getUTCMonth() + 1).padStart(2, '0')}_${String(cutoffDate.getUTCDate()).padStart(2, '0')}`;
  const prefix = `${tableName}_p_`;
  const existing = await listPartitions(db, tableName);
  const dropped: string[] = [];

  for (const pName of existing) {
    if (!pName.startsWith(prefix)) continue;
    const datePart = pName.slice(prefix.length);
    if (/^\d{4}_\d{2}_\d{2}$/.test(datePart) && datePart < cutoffStr) {
      await db.execute(sql.raw(`DROP TABLE IF EXISTS "${pName}"`));
      dropped.push(pName);
    }
  }
  return dropped;
}
