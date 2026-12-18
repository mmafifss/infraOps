import {
  and,
  desc,
  eq,
  gte,
  isNull,
  sql,
  type Database,
} from '@infraops/db';
import { apiTokens, assets, metricSamples } from '@infraops/db';
import { processAlertEvent } from '../engine/alert-engine.js';

export async function evaluateMetricsAndSilentAgents(
  db: Database,
  secretKey: string,
  now = new Date(),
): Promise<void> {
  // 1. Check active agent tokens bound to assets for silent (>5 min) & resource thresholds
  const agentTokens = await db
    .select({
      assetId: apiTokens.assetId,
      hostname: assets.hostname,
    })
    .from(apiTokens)
    .innerJoin(assets, eq(apiTokens.assetId, assets.id))
    .where(
      and(
        eq(apiTokens.scope, 'agent'),
        isNull(apiTokens.revokedAt),
        isNull(assets.deletedAt),
      ),
    );

  const tenMinAgo = new Date(now.getTime() - 10 * 60_000);
  const fiveMinAgo = new Date(now.getTime() - 5 * 60_000);

  for (const t of agentTokens) {
    if (!t.assetId) continue;

    const latestRows = await db
      .select()
      .from(metricSamples)
      .where(eq(metricSamples.assetId, t.assetId))
      .orderBy(desc(metricSamples.sampledAt))
      .limit(1);

    const latest = latestRows[0];
    const isSilent = !latest || latest.sampledAt < fiveMinAgo;

    await processAlertEvent(
      db,
      secretKey,
      {
        source: 'metric',
        sourceRefId: `agent_silent:${t.assetId}`,
        assetId: t.assetId,
        severity: 'warning',
        title: `Agent tidak melapor >5 menit: ${t.hostname}`,
        detail: { lastSampledAt: latest?.sampledAt?.toISOString() ?? null },
        isProblem: isSilent,
      },
      now,
    );

    if (!latest) continue;

    // Disk threshold: >= 85% warn, >= 95% critical
    const diskEntries = Object.entries(latest.diskPct ?? {});
    const maxDisk = diskEntries.reduce((m, [, v]) => Math.max(m, Number(v)), 0);
    await processAlertEvent(
      db,
      secretKey,
      {
        source: 'metric',
        sourceRefId: `disk:${t.assetId}`,
        assetId: t.assetId,
        severity: maxDisk >= 95 ? 'critical' : 'warning',
        title: `Disk penuh (${maxDisk.toFixed(1)}%): ${t.hostname}`,
        detail: { disks: latest.diskPct },
        isProblem: maxDisk >= 85,
      },
      now,
    );

    // CPU & RAM >= 90% sustained for 10 min
    const agg = await db
      .select({
        cnt: sql<number>`COUNT(*)::int`,
        minCpu: sql<number>`MIN(${metricSamples.cpuPct})`,
        minRam: sql<number>`MIN(${metricSamples.ramPct})`,
      })
      .from(metricSamples)
      .where(and(eq(metricSamples.assetId, t.assetId), gte(metricSamples.sampledAt, tenMinAgo)));

    const cnt = Number(agg[0]?.cnt ?? 0);
    const minCpu = Number(agg[0]?.minCpu ?? 0);
    const minRam = Number(agg[0]?.minRam ?? 0);

    await processAlertEvent(
      db,
      secretKey,
      {
        source: 'metric',
        sourceRefId: `cpu:${t.assetId}`,
        assetId: t.assetId,
        severity: 'critical',
        title: `CPU tinggi ≥90% (10m): ${t.hostname}`,
        detail: { minCpu, latestCpu: latest.cpuPct },
        isProblem: cnt >= 2 && minCpu >= 90,
      },
      now,
    );

    await processAlertEvent(
      db,
      secretKey,
      {
        source: 'metric',
        sourceRefId: `ram:${t.assetId}`,
        assetId: t.assetId,
        severity: 'critical',
        title: `RAM tinggi ≥90% (10m): ${t.hostname}`,
        detail: { minRam, latestRam: latest.ramPct },
        isProblem: cnt >= 2 && minRam >= 90,
      },
      now,
    );
  }
}
