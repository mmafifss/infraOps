import { and, eq, gte, isNull, sql, type Database } from '@infraops/db';
import {
  assets,
  capacityForecasts,
  eolCycles,
  eolProducts,
  lifecycleFindings,
  metricSamples,
} from '@infraops/db';
import { computeCapacityForecast, parseOsToEolProduct } from '@infraops/shared';
import { processAlertEvent } from '../engine/alert-engine.js';

export async function runCapacityForecastJob(
  db: Database,
  secretKey: string,
  now = new Date(),
): Promise<number> {
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 86_400_000);
  const activeAssets = await db
    .select({ id: assets.id, hostname: assets.hostname })
    .from(assets)
    .where(isNull(assets.deletedAt));

  let updated = 0;

  for (const asset of activeAssets) {
    const samples = await db
      .select({
        diskPct: metricSamples.diskPct,
        sampledAt: metricSamples.sampledAt,
      })
      .from(metricSamples)
      .where(and(eq(metricSamples.assetId, asset.id), gte(metricSamples.sampledAt, thirtyDaysAgo)));

    if (samples.length === 0) continue;

    // Group daily averages per mount
    const mountDays = new Map<string, Map<string, number[]>>();
    for (const s of samples) {
      const dayKey = s.sampledAt.toISOString().slice(0, 10);
      for (const [mount, pct] of Object.entries(s.diskPct ?? {})) {
        if (!mountDays.has(mount)) mountDays.set(mount, new Map());
        const dMap = mountDays.get(mount)!;
        if (!dMap.has(dayKey)) dMap.set(dayKey, []);
        dMap.get(dayKey)!.push(Number(pct));
      }
    }

    for (const [mount, dMap] of mountDays.entries()) {
      const sortedDays = Array.from(dMap.keys()).sort();
      const firstMs = new Date(`${sortedDays[0]}T00:00:00Z`).getTime();
      const points = sortedDays.map((d) => {
        const vals = dMap.get(d)!;
        const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
        const dayIndex = (new Date(`${d}T00:00:00Z`).getTime() - firstMs) / 86_400_000;
        return { dayIndex, valuePct: avg };
      });

      const forecast = computeCapacityForecast(points, now);
      await db
        .insert(capacityForecasts)
        .values({
          assetId: asset.id,
          metric: 'disk',
          mount,
          slopePerDay: forecast.slopePerDay,
          rSquared: forecast.rSquared,
          projectedFullAt: forecast.projectedFullAt,
          computedAt: now,
        })
        .onConflictDoUpdate({
          target: [capacityForecasts.assetId, capacityForecasts.metric, capacityForecasts.mount],
          set: {
            slopePerDay: forecast.slopePerDay,
            rSquared: forecast.rSquared,
            projectedFullAt: forecast.projectedFullAt,
            computedAt: now,
          },
        });
      updated++;

      if (forecast.projectedFullAt) {
        const daysLeft = (forecast.projectedFullAt.getTime() - now.getTime()) / 86_400_000;
        await processAlertEvent(
          db,
          secretKey,
          {
            source: 'capacity_forecast',
            sourceRefId: `cap:${asset.id}:${mount}`,
            assetId: asset.id,
            severity: daysLeft < 3 ? 'critical' : 'warning',
            title: `Disk ${mount} diproyeksikan penuh dalam ${Math.max(0, Math.round(daysLeft))} hari (${asset.hostname})`,
            detail: { mount, slopePerDay: forecast.slopePerDay, rSquared: forecast.rSquared },
            isProblem: daysLeft < 14,
          },
          now,
        );
      }
    }
  }

  return updated;
}

export async function syncEolProduct(
  db: Database,
  slug: string,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const res = await fetchFn(`https://endoflife.date/api/${encodeURIComponent(slug)}.json`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return false;
    const cycles = (await res.json()) as Array<{
      cycle: string | number;
      releaseDate?: string;
      eol?: string | boolean;
      lts?: boolean;
      latest?: string;
    }>;

    const [prod] = await db
      .insert(eolProducts)
      .values({ slug, name: slug, syncedAt: new Date() })
      .onConflictDoUpdate({
        target: eolProducts.slug,
        set: { syncedAt: new Date() },
      })
      .returning();
    if (!prod) return false;

    for (const c of cycles) {
      const cycleStr = String(c.cycle);
      const eolDate =
        typeof c.eol === 'string' && /^\d{4}-\d{2}-\d{2}/.test(c.eol)
          ? new Date(c.eol)
          : null;
      const releaseDate =
        typeof c.releaseDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(c.releaseDate)
          ? new Date(c.releaseDate)
          : null;

      await db
        .insert(eolCycles)
        .values({
          productId: prod.id,
          cycle: cycleStr,
          releaseDate,
          eolDate,
          lts: Boolean(c.lts),
          latestVersion: c.latest ?? null,
        })
        .onConflictDoUpdate({
          target: [eolCycles.productId, eolCycles.cycle],
          set: {
            releaseDate,
            eolDate,
            lts: Boolean(c.lts),
            latestVersion: c.latest ?? null,
          },
        });
    }
    return true;
  } catch {
    // D5-2: Never fail the app if endoflife.date is unreachable
    return false;
  }
}

export async function evaluateLifecycleFindings(
  db: Database,
  secretKey: string,
  now = new Date(),
): Promise<number> {
  const activeAssets = await db
    .select()
    .from(assets)
    .where(isNull(assets.deletedAt));

  let findingsCreated = 0;
  const soonThreshold = new Date(now.getTime() + 180 * 86_400_000);

  for (const a of activeAssets) {
    let slug = a.osProductSlug;
    let cycle = a.osCycle;
    if (!slug || !cycle) {
      const parsed = parseOsToEolProduct(a.os);
      if (parsed) {
        slug = parsed.productSlug;
        cycle = parsed.cycle;
        await db
          .update(assets)
          .set({ osProductSlug: slug, osCycle: cycle })
          .where(eq(assets.id, a.id));
      }
    }
    if (!slug || !cycle) continue;

    const rows = await db.execute(sql`
      SELECT ec.eol_date
      FROM eol_cycles ec
      JOIN eol_products ep ON ep.id = ec.product_id
      WHERE ep.slug = ${slug} AND ec.cycle = ${cycle}
      LIMIT 1
    `);
    const eolRaw = (rows.rows[0] as { eol_date?: string | Date | null } | undefined)?.eol_date;
    if (!eolRaw) continue;
    const eolDate = new Date(eolRaw);

    const kind = eolDate <= now ? 'os_eol' : eolDate <= soonThreshold ? 'os_eol_soon' : null;
    if (!kind) continue;

    const [existing] = await db
      .select()
      .from(lifecycleFindings)
      .where(and(eq(lifecycleFindings.assetId, a.id), eq(lifecycleFindings.kind, kind)))
      .limit(1);

    if (!existing) {
      await db.insert(lifecycleFindings).values({
        assetId: a.id,
        kind,
        eolDate,
        state: 'open',
        detectedAt: now,
      });
      findingsCreated++;
    }

    if (!existing || existing.state === 'open') {
      await processAlertEvent(
        db,
        secretKey,
        {
          source: 'eol',
          sourceRefId: `eol:${a.id}:${kind}`,
          assetId: a.id,
          severity: kind === 'os_eol' ? 'critical' : 'warning',
          title:
            kind === 'os_eol'
              ? `OS sudah End-of-Life: ${a.hostname} (${slug} ${cycle})`
              : `OS mendekati End-of-Life: ${a.hostname} (${slug} ${cycle})`,
          detail: { slug, cycle, eolDate: eolDate.toISOString() },
          isProblem: true,
        },
        now,
      );
    }
  }

  return findingsCreated;
}
