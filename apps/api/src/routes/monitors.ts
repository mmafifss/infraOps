import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, count, desc, eq, ilike, sql, type Database } from '@infraops/db';
import { monitorChecks, monitorDailyStats, monitors } from '@infraops/db';
import { PaginationQuerySchema } from '@infraops/shared';
import { audit } from '../lib/audit.js';
import { AppError } from '../lib/errors.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const MonitorTypeSchema = z.enum(['http', 'ping', 'tcp', 'ssl']);
const MonitorStateSchema = z.enum(['up', 'down', 'degraded', 'unknown']);

const ListMonitorsQuerySchema = PaginationQuerySchema.extend({
  type: MonitorTypeSchema.optional(),
  state: MonitorStateSchema.optional(),
  asset_id: z.string().uuid().optional(),
});

const CreateMonitorSchema = z.object({
  assetId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(160),
  type: MonitorTypeSchema,
  target: z.string().trim().min(1).max(500),
  port: z.number().int().min(1).max(65535).nullable().optional(),
  expectedStatus: z.string().trim().default('200-399'),
  keyword: z.string().trim().max(200).nullable().optional(),
  intervalSeconds: z.number().int().min(30).max(86400).default(60),
  timeoutMs: z.number().int().min(500).max(30000).default(5000),
  failureThreshold: z.number().int().min(1).max(20).default(3),
  recoveryThreshold: z.number().int().min(1).max(20).default(2),
  degradedLatencyMs: z.number().int().min(50).max(30000).nullable().optional(),
  isActive: z.boolean().default(true),
  sslWarnDays: z.array(z.number().int().min(1).max(365)).default([30, 14, 7, 3, 1]),
});

const UpdateMonitorSchema = CreateMonitorSchema.partial();
const IdParamSchema = z.object({ id: z.string().uuid() });

export function registerMonitorRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
) {
  app.get(
    '/api/v1/monitors',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Monitors'],
        summary: 'Daftar monitor dengan filter & pagination',
        querystring: ListMonitorsQuerySchema,
      },
    },
    async (request) => {
      const { page, page_size, q, type, state, asset_id } = ListMonitorsQuerySchema.parse(
        request.query,
      );
      const offset = (page - 1) * page_size;
      const conds = [];
      if (type) conds.push(eq(monitors.type, type));
      if (state) conds.push(eq(monitors.currentState, state));
      if (asset_id) conds.push(eq(monitors.assetId, asset_id));
      if (q) conds.push(ilike(monitors.name, `%${q}%`));

      const where = conds.length > 0 ? and(...conds) : undefined;
      const [totalRow] = await db.select({ total: count() }).from(monitors).where(where);
      const rows = await db
        .select()
        .from(monitors)
        .where(where)
        .orderBy(desc(monitors.createdAt))
        .limit(page_size)
        .offset(offset);

      return { data: rows, meta: { page, page_size, total: Number(totalRow?.total ?? 0) } };
    },
  );

  app.get(
    '/api/v1/monitors/:id',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Monitors'],
        summary: 'Detail monitor, riwayat check terbaru, dan uptime 30 hari',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [monitor] = await db.select().from(monitors).where(eq(monitors.id, id)).limit(1);
      if (!monitor) {
        throw new AppError(404, 'NOT_FOUND', 'Monitor tidak ditemukan');
      }

      const recentChecks = await db
        .select()
        .from(monitorChecks)
        .where(eq(monitorChecks.monitorId, id))
        .orderBy(desc(monitorChecks.checkedAt))
        .limit(50);

      const daily = await db
        .select({
          total: sql<number>`COALESCE(SUM(${monitorDailyStats.checksTotal}), 0)`,
          up: sql<number>`COALESCE(SUM(${monitorDailyStats.checksUp}), 0)`,
        })
        .from(monitorDailyStats)
        .where(
          and(
            eq(monitorDailyStats.monitorId, id),
            sql`${monitorDailyStats.day} >= (CURRENT_DATE - INTERVAL '30 days')`,
          ),
        );

      const totalDaily = Number(daily[0]?.total ?? 0);
      const upDaily = Number(daily[0]?.up ?? 0);
      let uptime30dPct: number | null = null;
      if (totalDaily > 0) {
        uptime30dPct = Math.round((upDaily / totalDaily) * 10000) / 100;
      } else if (recentChecks.length > 0) {
        const upRecent = recentChecks.filter((c) => c.status !== 'down').length;
        uptime30dPct = Math.round((upRecent / recentChecks.length) * 10000) / 100;
      }

      return {
        data: {
          ...monitor,
          uptime30dPct,
          recentChecks,
        },
      };
    },
  );

  app.post(
    '/api/v1/monitors',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Monitors'],
        summary: 'Buat monitor baru',
        body: CreateMonitorSchema,
      },
    },
    async (request, reply) => {
      const body = CreateMonitorSchema.parse(request.body);
      const [created] = await db
        .insert(monitors)
        .values({
          assetId: body.assetId ?? null,
          name: body.name,
          type: body.type,
          target: body.target,
          port: body.port ?? null,
          expectedStatus: body.expectedStatus,
          keyword: body.keyword ?? null,
          intervalSeconds: body.intervalSeconds,
          timeoutMs: body.timeoutMs,
          failureThreshold: body.failureThreshold,
          recoveryThreshold: body.recoveryThreshold,
          degradedLatencyMs: body.degradedLatencyMs ?? null,
          isActive: body.isActive,
          sslWarnDays: body.sslWarnDays,
        })
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'monitor.create',
        entityType: 'monitor',
        entityId: created?.id,
        diff: { name: body.name, type: body.type, target: body.target },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );

  app.patch(
    '/api/v1/monitors/:id',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Monitors'],
        summary: 'Ubah monitor',
        params: IdParamSchema,
        body: UpdateMonitorSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const body = UpdateMonitorSchema.parse(request.body);

      const [existing] = await db.select().from(monitors).where(eq(monitors.id, id)).limit(1);
      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'Monitor tidak ditemukan');
      }

      const [updated] = await db
        .update(monitors)
        .set({
          ...body,
          updatedAt: new Date(),
        })
        .where(eq(monitors.id, id))
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'monitor.update',
        entityType: 'monitor',
        entityId: id,
        diff: body,
        ip: request.ip,
      });

      return { data: updated };
    },
  );

  app.delete(
    '/api/v1/monitors/:id',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Monitors'],
        summary: 'Hapus monitor (admin)',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [existing] = await db
        .select({ id: monitors.id })
        .from(monitors)
        .where(eq(monitors.id, id))
        .limit(1);
      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'Monitor tidak ditemukan');
      }

      await db.delete(monitors).where(eq(monitors.id, id));
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'monitor.delete',
        entityType: 'monitor',
        entityId: id,
        ip: request.ip,
      });
      return { ok: true };
    },
  );
}
