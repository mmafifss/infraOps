import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, asc, eq, gte, type Database } from '@infraops/db';
import { metricSamples } from '@infraops/db';
import { AppError } from '../lib/errors.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const MetricsPushSchema = z.object({
  cpu_pct: z.number().min(0).max(100),
  ram_pct: z.number().min(0).max(100),
  disks: z.record(z.string(), z.number().min(0).max(100)).default({}),
  load1: z.number().min(0).default(0),
  uptime_seconds: z.number().int().min(0).default(0),
  sampled_at: z.string().datetime().optional(),
});

const AssetIdParamSchema = z.object({ id: z.string().uuid() });
const RangeQuerySchema = z.object({
  range: z.enum(['24h', '7d']).default('24h'),
});

export function registerMetricsRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
) {
  app.post(
    '/api/v1/metrics/push',
    {
      preHandler: [auth.requireScope('agent')],
      config: {
        rateLimit: {
          max: 120,
          timeWindow: '1 minute',
        },
      },
      schema: {
        tags: ['Metrics'],
        summary: 'Ingest metrik dari agen Linux (Bearer token scope agent)',
        body: MetricsPushSchema,
      },
    },
    async (request, reply) => {
      const assetId = request.auth?.token?.assetId;
      if (!assetId) {
        throw new AppError(400, 'TOKEN_NO_ASSET', 'Token agent tidak terikat ke asset_id');
      }
      const body = MetricsPushSchema.parse(request.body);
      const sampledAt = body.sampled_at ? new Date(body.sampled_at) : new Date();

      const [inserted] = await db
        .insert(metricSamples)
        .values({
          assetId,
          cpuPct: body.cpu_pct,
          ramPct: body.ram_pct,
          diskPct: body.disks,
          load1: body.load1,
          uptimeSeconds: body.uptime_seconds,
          sampledAt,
        })
        .returning({ id: metricSamples.id, sampledAt: metricSamples.sampledAt });

      return reply.status(201).send({ data: inserted });
    },
  );

  app.get(
    '/api/v1/assets/:id/metrics',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Metrics'],
        summary: 'Ambil time-series metrik aset (24h atau 7d)',
        params: AssetIdParamSchema,
        querystring: RangeQuerySchema,
      },
    },
    async (request) => {
      const { id } = AssetIdParamSchema.parse(request.params);
      const { range } = request.query as z.infer<typeof RangeQuerySchema>;
      const hours = range === '7d' ? 24 * 7 : 24;
      const since = new Date(Date.now() - hours * 3_600_000);

      const rows = await db
        .select()
        .from(metricSamples)
        .where(and(eq(metricSamples.assetId, id), gte(metricSamples.sampledAt, since)))
        .orderBy(asc(metricSamples.sampledAt))
        .limit(2000);

      return { data: rows };
    },
  );
}
