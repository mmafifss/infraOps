import {
  dropPartitionsOlderThan,
  ensureDailyPartitions,
  sql,
  type Database,
} from '@infraops/db';

export async function rollupDailyMonitorStats(db: Database, targetDay?: Date): Promise<number> {
  // Roll up monitor_checks into monitor_daily_stats (excluding maintenance windows per Section E)
  const dayFilter = targetDay
    ? sql`AND date_trunc('day', mc.checked_at AT TIME ZONE 'UTC') = date_trunc('day', ${targetDay.toISOString()}::timestamptz AT TIME ZONE 'UTC')`
    : sql``;

  const res = await db.execute(sql`
    INSERT INTO monitor_daily_stats (monitor_id, day, checks_total, checks_up, avg_latency_ms, p95_latency_ms)
    SELECT
      mc.monitor_id,
      (mc.checked_at AT TIME ZONE 'UTC')::date AS day,
      COUNT(*)::int AS checks_total,
      COUNT(*) FILTER (WHERE mc.status IN ('up', 'degraded'))::int AS checks_up,
      COALESCE(AVG(mc.latency_ms), 0)::real AS avg_latency_ms,
      COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY mc.latency_ms), 0)::real AS p95_latency_ms
    FROM monitor_checks mc
    JOIN monitors m ON m.id = mc.monitor_id
    WHERE NOT EXISTS (
      SELECT 1 FROM maintenance_windows mw
      WHERE mw.suppress_alerts = true
        AND mc.checked_at >= mw.starts_at
        AND mc.checked_at <= mw.ends_at
        AND (
          mw.scope = 'all'
          OR (mw.scope = 'monitor' AND mw.monitor_id = m.id)
          OR (mw.scope = 'asset' AND mw.asset_id = m.asset_id)
        )
    )
    ${dayFilter}
    GROUP BY mc.monitor_id, (mc.checked_at AT TIME ZONE 'UTC')::date
    ON CONFLICT (monitor_id, day) DO UPDATE SET
      checks_total = EXCLUDED.checks_total,
      checks_up = EXCLUDED.checks_up,
      avg_latency_ms = EXCLUDED.avg_latency_ms,
      p95_latency_ms = EXCLUDED.p95_latency_ms
  `);

  return res.rowCount ?? 0;
}

export async function rollupHourlyLogStats(db: Database): Promise<number> {
  const res = await db.execute(sql`
    INSERT INTO log_hourly_stats (asset_id, hour, event_type, count, distinct_ips)
    SELECT
      asset_id,
      date_trunc('hour', occurred_at AT TIME ZONE 'UTC') AS hour,
      event_type,
      COUNT(*)::int AS count,
      COUNT(DISTINCT source_ip)::int AS distinct_ips
    FROM log_events
    WHERE asset_id IS NOT NULL
    GROUP BY asset_id, date_trunc('hour', occurred_at AT TIME ZONE 'UTC'), event_type
    ON CONFLICT (asset_id, hour, event_type) DO UPDATE SET
      count = EXCLUDED.count,
      distinct_ips = EXCLUDED.distinct_ips
  `);
  return res.rowCount ?? 0;
}

export async function runRollupAndPrune(
  db: Database,
  retentionDays: number,
  now = new Date(),
): Promise<{ rolledUpRows: number; droppedPartitions: string[] }> {
  // Always ensure future partitions exist first
  await ensureDailyPartitions(db, 'monitor_checks', 7, now);
  await ensureDailyPartitions(db, 'metric_samples', 7, now);
  await ensureDailyPartitions(db, 'log_events', 7, now);
  // Compute rollup BEFORE dropping partitions (per B4)
  const rolledUpRows = await rollupDailyMonitorStats(db);
  await rollupHourlyLogStats(db);
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
  const droppedMonitorParts = await dropPartitionsOlderThan(db, 'monitor_checks', cutoff);
  const droppedMetricParts = await dropPartitionsOlderThan(db, 'metric_samples', cutoff);
  const droppedLogParts = await dropPartitionsOlderThan(db, 'log_events', cutoff);
  return {
    rolledUpRows,
    droppedPartitions: [...droppedMonitorParts, ...droppedMetricParts, ...droppedLogParts],
  };
}
