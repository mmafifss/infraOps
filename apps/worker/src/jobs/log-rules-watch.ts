import { eq, sql, type Database } from '@infraops/db';
import { logRules } from '@infraops/db';
import { processAlertEvent } from '../engine/alert-engine.js';

export async function evaluateLogRules(
  db: Database,
  secretKey: string,
  now = new Date(),
): Promise<number> {
  const activeRules = await db.select().from(logRules).where(eq(logRules.isActive, true));
  let triggered = 0;

  for (const rule of activeRules) {
    const windowStart = new Date(now.getTime() - rule.windowSeconds * 1000);

    if (rule.groupBy === 'source_ip') {
      const hits = await db.execute(sql`
        SELECT
          source_ip::text AS key_ip,
          asset_id,
          COUNT(*)::int AS cnt
        FROM log_events
        WHERE event_type = ${rule.eventType}
          AND source_ip IS NOT NULL
          AND occurred_at >= ${windowStart}
          AND occurred_at <= ${now}
        GROUP BY source_ip, asset_id
        HAVING COUNT(*) >= ${rule.threshold}
      `);

      for (const row of hits.rows as Array<{ key_ip: string; asset_id: string | null; cnt: number }>) {
        triggered++;
        await processAlertEvent(
          db,
          secretKey,
          {
            source: 'log_rule',
            sourceRefId: `${rule.id}:ip:${row.key_ip}`,
            assetId: row.asset_id,
            severity: rule.severity,
            title: `${rule.name} (${row.key_ip}: ${row.cnt}x)`,
            detail: { ruleId: rule.id, sourceIp: row.key_ip, count: row.cnt },
            isProblem: true,
          },
          now,
        );
      }
    } else {
      const hits = await db.execute(sql`
        SELECT
          asset_id,
          COUNT(*)::int AS cnt
        FROM log_events
        WHERE event_type = ${rule.eventType}
          AND asset_id IS NOT NULL
          AND occurred_at >= ${windowStart}
          AND occurred_at <= ${now}
        GROUP BY asset_id
        HAVING COUNT(*) >= ${rule.threshold}
      `);

      for (const row of hits.rows as Array<{ asset_id: string; cnt: number }>) {
        triggered++;
        await processAlertEvent(
          db,
          secretKey,
          {
            source: 'log_rule',
            sourceRefId: `${rule.id}:asset:${row.asset_id}`,
            assetId: row.asset_id,
            severity: rule.severity,
            title: `${rule.name} (${row.cnt}x)`,
            detail: { ruleId: rule.id, assetId: row.asset_id, count: row.cnt },
            isProblem: true,
          },
          now,
        );
      }
    }
  }

  return triggered;
}
