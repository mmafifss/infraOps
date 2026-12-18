import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, desc, ilike, inArray, isNull, or, sql, type Database } from '@infraops/db';
import {
  alerts,
  assets,
  documents,
  glossaryTerms,
  ipAddresses,
  monitorDailyStats,
  monitors,
  runbooks,
} from '@infraops/db';
import type { createAuthMiddleware } from '../plugins/auth.js';

const SearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(120),
});

export function registerOverviewRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
) {
  app.get(
    '/api/v1/overview',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Overview'],
        summary: 'KPI Dashboard Overview (monitors, SSL, alerts, uptime 30 hari)',
      },
    },
    async () => {
      const allMonitors = await db.select().from(monitors);
      const monitorsTotal = allMonitors.length;
      const monitorsUp = allMonitors.filter((m) => m.currentState === 'up').length;
      const monitorsDown = allMonitors.filter((m) => m.currentState === 'down').length;
      const monitorsDegraded = allMonitors.filter((m) => m.currentState === 'degraded').length;

      const thirtyDaysFromNow = new Date(Date.now() + 30 * 86_400_000);
      const sslExpiringCount = allMonitors.filter(
        (m) => m.sslExpiryDate !== null && m.sslExpiryDate <= thirtyDaysFromNow,
      ).length;

      const activeAlerts = await db
        .select()
        .from(alerts)
        .where(inArray(alerts.state, ['firing', 'acknowledged']))
        .orderBy(desc(alerts.lastFiredAt))
        .limit(20);

      const criticalAlertsCount = activeAlerts.filter((a) => a.severity === 'critical').length;

      const dailyAgg = await db
        .select({
          total: sql<number>`COALESCE(SUM(${monitorDailyStats.checksTotal}), 0)`,
          up: sql<number>`COALESCE(SUM(${monitorDailyStats.checksUp}), 0)`,
        })
        .from(monitorDailyStats)
        .where(sql`${monitorDailyStats.day} >= (CURRENT_DATE - INTERVAL '30 days')`);

      const totalChecks = Number(dailyAgg[0]?.total ?? 0);
      const upChecks = Number(dailyAgg[0]?.up ?? 0);
      const uptime30dPct =
        totalChecks > 0 ? Math.round((upChecks / totalChecks) * 10000) / 100 : null;

      return {
        data: {
          monitorsTotal,
          monitorsUp,
          monitorsDown,
          monitorsDegraded,
          sslExpiringCount,
          activeAlertsCount: activeAlerts.length,
          criticalAlertsCount,
          uptime30dPct,
          recentAlerts: activeAlerts.slice(0, 10),
          downMonitors: allMonitors.filter((m) => m.currentState === 'down'),
        },
      };
    },
  );

  app.get(
    '/api/v1/search',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Search'],
        summary: 'Quick search Ctrl+K (hostname, asset tag, IP, monitor)',
        querystring: SearchQuerySchema,
      },
    },
    async (request) => {
      const { q } = SearchQuerySchema.parse(request.query);

      const matchedAssets = await db
        .select({
          id: assets.id,
          hostname: assets.hostname,
          assetTag: assets.assetTag,
          type: assets.type,
        })
        .from(assets)
        .where(
          and(
            isNull(assets.deletedAt),
            or(ilike(assets.hostname, `%${q}%`), ilike(assets.assetTag, `%${q}%`)),
          ),
        )
        .limit(8);

      const matchedIps = await db
        .select({
          id: ipAddresses.id,
          ipAddress: ipAddresses.ipAddress,
          assetId: ipAddresses.assetId,
          subnetId: ipAddresses.subnetId,
        })
        .from(ipAddresses)
        .where(sql`${ipAddresses.ipAddress}::text ILIKE ${`%${q}%`}`)
        .limit(8);

      const matchedMonitors = await db
        .select({
          id: monitors.id,
          name: monitors.name,
          target: monitors.target,
          currentState: monitors.currentState,
        })
        .from(monitors)
        .where(or(ilike(monitors.name, `%${q}%`), ilike(monitors.target, `%${q}%`)))
        .limit(8);

      const matchedRunbooks = await db
        .select({
          id: runbooks.id,
          title: runbooks.title,
          category: runbooks.category,
        })
        .from(runbooks)
        .where(
          and(
            isNull(runbooks.deletedAt),
            sql`to_tsvector('simple', coalesce(${runbooks.title}, '') || ' ' || coalesce(${runbooks.contentMarkdown}, '')) @@ plainto_tsquery('simple', ${q})`,
          ),
        )
        .limit(8);

      const matchedDocuments = await db
        .select({
          id: documents.id,
          title: documents.title,
          slug: documents.slug,
          docType: documents.docType,
        })
        .from(documents)
        .where(
          and(
            isNull(documents.deletedAt),
            or(ilike(documents.title, `%${q}%`), ilike(documents.contentMarkdown, `%${q}%`)),
          ),
        )
        .limit(5);

      const matchedGlossary = await db
        .select({
          id: glossaryTerms.id,
          term: glossaryTerms.term,
          expansion: glossaryTerms.expansion,
          definitionId: glossaryTerms.definitionId,
        })
        .from(glossaryTerms)
        .where(or(ilike(glossaryTerms.term, `%${q}%`), ilike(glossaryTerms.definitionId, `%${q}%`)))
        .limit(5);

      return {
        data: {
          assets: matchedAssets,
          ips: matchedIps,
          monitors: matchedMonitors,
          runbooks: matchedRunbooks,
          documents: matchedDocuments,
          glossary: matchedGlossary,
        },
      };
    },
  );
}
