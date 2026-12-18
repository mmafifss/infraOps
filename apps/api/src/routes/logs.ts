import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  and,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  lte,
  ne,
  sql,
  type Database,
} from '@infraops/db';
import { firewallRules, logEvents, logRules } from '@infraops/db';
import { PaginationQuerySchema, parseRawLogLine, sha256Hex } from '@infraops/shared';
import { audit } from '../lib/audit.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const LogSourceSchema = z.enum(['nginx', 'apache', 'ssh', 'firewall', 'syslog', 'other']);
const LogEventTypeSchema = z.enum(['http_5xx', 'http_4xx_burst', 'brute_force', 'port_scan', 'other']);

const IngestItemSchema = z.object({
  raw: z.string().max(4096).optional(),
  source: LogSourceSchema.optional(),
  level: z.string().max(32).optional(),
  event_type: LogEventTypeSchema.optional(),
  source_ip: z.string().nullable().optional(),
  dest_port: z.number().int().min(1).max(65535).nullable().optional(),
  status_code: z.number().int().min(100).max(599).nullable().optional(),
  message: z.string().max(4096).optional(),
  occurred_at: z.string().datetime().optional(),
});

const IngestBatchSchema = z.object({
  asset_id: z.string().uuid().optional(),
  lines: z.array(IngestItemSchema).min(1).max(2000),
});

const ListLogsQuerySchema = PaginationQuerySchema.extend({
  asset_id: z.string().uuid().optional(),
  source: LogSourceSchema.optional(),
  event_type: LogEventTypeSchema.optional(),
  source_ip: z.string().trim().optional(),
});

const CorrelateFirewallQuerySchema = z.object({
  asset_id: z.string().uuid(),
  port: z.coerce.number().int().min(1).max(65535),
});

const CreateLogRuleSchema = z.object({
  name: z.string().trim().min(1).max(160),
  eventType: LogEventTypeSchema,
  windowSeconds: z.number().int().min(10).max(86400),
  threshold: z.number().int().min(1).max(100000),
  groupBy: z.enum(['asset', 'source_ip']).default('source_ip'),
  severity: z.enum(['critical', 'warning', 'info']).default('warning'),
  isActive: z.boolean().default(true),
});

export function registerLogRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
) {
  app.post(
    '/api/v1/logs/ingest',
    {
      preHandler: [auth.requireScope('log_ingest')],
      config: {
        rateLimit: {
          max: 120,
          timeWindow: '1 minute',
        },
      },
      schema: {
        tags: ['Logs'],
        summary: 'Ingest batch log (max 1 MB, dedup otomatis, Bearer token scope log_ingest)',
        body: IngestBatchSchema,
      },
    },
    async (request, reply) => {
      const body = IngestBatchSchema.parse(request.body);
      const assetId = request.auth?.token?.assetId ?? body.asset_id ?? null;
      const idempKey = request.headers['idempotency-key'];
      const now = new Date();

      const rowsToInsert = body.lines.map((item, idx) => {
        const parsed = item.raw ? parseRawLogLine(item.raw) : null;
        const message = (item.message ?? parsed?.message ?? item.raw ?? '').slice(0, 2048);
        const occurredAt = item.occurred_at ? new Date(item.occurred_at) : now;
        const dedupSource = idempKey
          ? `${String(idempKey)}|${idx}`
          : `${assetId ?? ''}|${occurredAt.toISOString()}|${message}`;

        return {
          assetId,
          source: item.source ?? parsed?.source ?? 'other',
          level: item.level ?? parsed?.level ?? 'info',
          eventType: item.event_type ?? parsed?.eventType ?? 'other',
          sourceIp: item.source_ip ?? parsed?.sourceIp ?? null,
          destPort: item.dest_port ?? parsed?.destPort ?? null,
          statusCode: item.status_code ?? parsed?.statusCode ?? null,
          message,
          dedupHash: sha256Hex(dedupSource),
          occurredAt,
        };
      });

      const hashes = rowsToInsert.map((r) => r.dedupHash);
      const existing = await db
        .select({ dedupHash: logEvents.dedupHash })
        .from(logEvents)
        .where(inArray(logEvents.dedupHash, hashes));
      const existingSet = new Set(existing.map((e) => e.dedupHash));

      const fresh = rowsToInsert.filter((r) => !existingSet.has(r.dedupHash));
      if (fresh.length > 0) {
        await db.insert(logEvents).values(fresh);
      }

      return reply.status(201).send({
        data: {
          received: body.lines.length,
          inserted: fresh.length,
          deduped: body.lines.length - fresh.length,
        },
      });
    },
  );

  app.get(
    '/api/v1/logs',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Logs'],
        summary: 'Daftar log events dengan filter & pagination',
        querystring: ListLogsQuerySchema,
      },
    },
    async (request) => {
      const { page, page_size, asset_id, source, event_type, source_ip, q } =
        ListLogsQuerySchema.parse(request.query);
      const offset = (page - 1) * page_size;
      const conds = [];
      if (asset_id) conds.push(eq(logEvents.assetId, asset_id));
      if (source) conds.push(eq(logEvents.source, source));
      if (event_type) conds.push(eq(logEvents.eventType, event_type));
      if (source_ip) conds.push(sql`${logEvents.sourceIp}::text = ${source_ip}`);
      if (q) conds.push(ilike(logEvents.message, `%${q}%`));

      const where = conds.length > 0 ? and(...conds) : undefined;
      const [totalRow] = await db.select({ total: count() }).from(logEvents).where(where);
      const rows = await db
        .select()
        .from(logEvents)
        .where(where)
        .orderBy(desc(logEvents.occurredAt))
        .limit(page_size)
        .offset(offset);

      return { data: rows, meta: { page, page_size, total: Number(totalRow?.total ?? 0) } };
    },
  );

  app.get(
    '/api/v1/logs/stats',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Logs'],
        summary: 'Statistik 5xx per jam & top IP brute force (24 jam terakhir)',
      },
    },
    async () => {
      const since = new Date(Date.now() - 24 * 3_600_000);

      const hourly5xx = await db.execute(sql`
        SELECT
          date_trunc('hour', occurred_at AT TIME ZONE 'UTC') AS hour,
          COUNT(*)::int AS total
        FROM log_events
        WHERE event_type = 'http_5xx' AND occurred_at >= ${since}
        GROUP BY 1
        ORDER BY 1 ASC
      `);

      const topBruteIps = await db.execute(sql`
        SELECT
          source_ip::text AS ip,
          COUNT(*)::int AS attempts
        FROM log_events
        WHERE event_type = 'brute_force' AND source_ip IS NOT NULL AND occurred_at >= ${since}
        GROUP BY 1
        ORDER BY 2 DESC
        LIMIT 10
      `);

      return {
        data: {
          hourly5xx: hourly5xx.rows,
          topBruteIps: topBruteIps.rows,
        },
      };
    },
  );

  app.get(
    '/api/v1/logs/correlate-firewall',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Logs'],
        summary: 'Korelasi D5: cari firewall rule untuk asset_id & port',
        querystring: CorrelateFirewallQuerySchema,
      },
    },
    async (request) => {
      const { asset_id, port } = CorrelateFirewallQuerySchema.parse(request.query);
      const rules = await db
        .select()
        .from(firewallRules)
        .where(
          and(
            eq(firewallRules.assetId, asset_id),
            lte(firewallRules.portStart, port),
            gte(firewallRules.portEnd, port),
            ne(firewallRules.status, 'closed'),
          ),
        );

      if (rules.length === 0) {
        return {
          data: {
            recorded: false,
            finding: 'TIDAK ADA RULE TERCATAT',
            rules: [],
          },
        };
      }

      return {
        data: {
          recorded: true,
          finding: null,
          rules,
        },
      };
    },
  );

  app.get(
    '/api/v1/log-rules',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Logs'],
        summary: 'Daftar aturan deteksi keamanan log',
      },
    },
    async () => {
      const rows = await db.select().from(logRules).orderBy(desc(logRules.createdAt));
      return { data: rows };
    },
  );

  app.post(
    '/api/v1/log-rules',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Logs'],
        summary: 'Tambah aturan deteksi log',
        body: CreateLogRuleSchema,
      },
    },
    async (request, reply) => {
      const body = CreateLogRuleSchema.parse(request.body);
      const [created] = await db.insert(logRules).values(body).returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'log_rule.create',
        entityType: 'log_rule',
        entityId: created?.id,
        diff: body,
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );
}
