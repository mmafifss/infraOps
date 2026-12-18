import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, asc, count, desc, eq, gte, inArray, isNull, lte, or, sql, type Database } from '@infraops/db';
import { alerts, changeAssets, changes, incidentEvents, incidents, runbooks } from '@infraops/db';
import { PaginationQuerySchema } from '@infraops/shared';
import { audit } from '../lib/audit.js';
import { AppError } from '../lib/errors.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const IncidentStatusSchema = z.enum(['open', 'investigating', 'mitigated', 'resolved']);
const SeveritySchema = z.enum(['critical', 'warning', 'info']);

const ListIncidentsQuerySchema = PaginationQuerySchema.extend({
  status: IncidentStatusSchema.optional(),
  severity: SeveritySchema.optional(),
  asset_id: z.string().uuid().optional(),
  category: z.string().trim().optional(),
});

const CreateIncidentSchema = z.object({
  assetId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(200),
  severity: SeveritySchema.default('critical'),
  category: z.string().trim().min(1).max(80).default('infrastructure'),
  startedAt: z.string().datetime().optional(),
  detectedAt: z.string().datetime().optional(),
  sourceAlertId: z.string().uuid().nullable().optional(),
});

const UpdateIncidentSchema = z.object({
  status: IncidentStatusSchema.optional(),
  severity: SeveritySchema.optional(),
  category: z.string().trim().min(1).max(80).optional(),
  rootCause: z.string().max(4000).nullable().optional(),
  resolutionNotes: z.string().max(4000).nullable().optional(),
  followUpActions: z.string().max(4000).nullable().optional(),
});

const AddEventSchema = z.object({
  body: z.string().trim().min(1).max(4000),
});

const IdParamSchema = z.object({ id: z.string().uuid() });

export function registerIncidentRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
) {
  app.get(
    '/api/v1/incidents/metrics',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Incidents'],
        summary: 'Hitung MTTR, MTTD, frekuensi downtime, dan kategori terbanyak (Rumus E)',
      },
    },
    async (request) => {
      const days = Math.min(365, Math.max(1, Number((request.query as { days?: string }).days ?? 30)));
      const since = new Date(Date.now() - days * 86_400_000);

      const allInPeriod = await db
        .select()
        .from(incidents)
        .where(gte(incidents.startedAt, since));

      const resolvedInPeriod = await db
        .select()
        .from(incidents)
        .where(and(eq(incidents.status, 'resolved'), gte(incidents.resolvedAt, since)));

      const mttdSeconds =
        allInPeriod.length > 0
          ? Math.round(
              allInPeriod.reduce(
                (acc, inc) =>
                  acc + Math.max(0, (inc.detectedAt.getTime() - inc.startedAt.getTime()) / 1000),
                0,
              ) / allInPeriod.length,
            )
          : 0;

      const mttrSeconds =
        resolvedInPeriod.length > 0
          ? Math.round(
              resolvedInPeriod.reduce(
                (acc, inc) =>
                  acc +
                  Math.max(
                    0,
                    ((inc.resolvedAt?.getTime() ?? inc.startedAt.getTime()) -
                      inc.startedAt.getTime()) /
                      1000,
                  ),
                0,
              ) / resolvedInPeriod.length,
            )
          : 0;

      const categoryCounts = new Map<string, number>();
      for (const inc of allInPeriod) {
        categoryCounts.set(inc.category, (categoryCounts.get(inc.category) ?? 0) + 1);
      }
      const topCategories = Array.from(categoryCounts.entries())
        .map(([category, total]) => ({ category, total }))
        .sort((a, b) => b.total - a.total);

      return {
        data: {
          days,
          totalIncidents: allInPeriod.length,
          resolvedIncidents: resolvedInPeriod.length,
          mttdSeconds,
          mttrSeconds,
          topCategories,
        },
      };
    },
  );

  app.get(
    '/api/v1/incidents',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Incidents'],
        summary: 'Daftar insiden dengan filter & pagination',
        querystring: ListIncidentsQuerySchema,
      },
    },
    async (request) => {
      const { page, page_size, status, severity, asset_id, category } =
        ListIncidentsQuerySchema.parse(request.query);
      const offset = (page - 1) * page_size;
      const conds = [];
      if (status) conds.push(eq(incidents.status, status));
      if (severity) conds.push(eq(incidents.severity, severity));
      if (asset_id) conds.push(eq(incidents.assetId, asset_id));
      if (category) conds.push(eq(incidents.category, category));

      const where = conds.length > 0 ? and(...conds) : undefined;
      const [totalRow] = await db.select({ total: count() }).from(incidents).where(where);
      const rows = await db
        .select()
        .from(incidents)
        .where(where)
        .orderBy(desc(incidents.startedAt))
        .limit(page_size)
        .offset(offset);

      return { data: rows, meta: { page, page_size, total: Number(totalRow?.total ?? 0) } };
    },
  );

  app.get(
    '/api/v1/incidents/:id',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Incidents'],
        summary: 'Detail insiden, timeline events, dan runbook terkait (D5)',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [incident] = await db.select().from(incidents).where(eq(incidents.id, id)).limit(1);
      if (!incident) {
        throw new AppError(404, 'NOT_FOUND', 'Insiden tidak ditemukan');
      }

      const events = await db
        .select()
        .from(incidentEvents)
        .where(eq(incidentEvents.incidentId, id))
        .orderBy(asc(incidentEvents.at));

      const relatedConds = [];
      if (incident.assetId) relatedConds.push(eq(runbooks.assetId, incident.assetId));
      relatedConds.push(eq(runbooks.category, incident.category));

      const relatedRunbooks = await db
        .select({
          id: runbooks.id,
          title: runbooks.title,
          category: runbooks.category,
          assetId: runbooks.assetId,
        })
        .from(runbooks)
        .where(and(isNull(runbooks.deletedAt), or(...relatedConds)))
        .orderBy(sql`CASE WHEN ${runbooks.assetId} IS NOT NULL THEN 0 ELSE 1 END`)
        .limit(10);

      // T-508: 24h change correlation before incident startedAt
      const windowStart = new Date(incident.startedAt.getTime() - 24 * 3600_000);
      let suspectedChanges: Array<typeof changes.$inferSelect> = [];
      if (incident.assetId) {
        const assetChangeLinks = await db
          .select({ changeId: changeAssets.changeId })
          .from(changeAssets)
          .where(eq(changeAssets.assetId, incident.assetId));
        const linkedIds = assetChangeLinks.map((l) => l.changeId);
        const changeConds = [eq(changes.assetId, incident.assetId)];
        if (linkedIds.length > 0) {
          changeConds.push(inArray(changes.id, linkedIds));
        }
        suspectedChanges = await db
          .select()
          .from(changes)
          .where(
            and(
              or(...changeConds),
              gte(changes.createdAt, windowStart),
              lte(changes.createdAt, incident.startedAt),
            ),
          )
          .orderBy(desc(changes.createdAt))
          .limit(10);
      }

      return {
        data: {
          ...incident,
          code: `INC-${String(incident.number).padStart(4, '0')}`,
          events,
          relatedRunbooks,
          suspectedChanges,
        },
      };
    },
  );

  app.post(
    '/api/v1/incidents',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Incidents'],
        summary: 'Buat insiden baru (dukung konversi dari sourceAlertId sesuai D5)',
        body: CreateIncidentSchema,
      },
    },
    async (request, reply) => {
      const body = CreateIncidentSchema.parse(request.body);
      const now = new Date();
      let assetId = body.assetId ?? null;
      let severity = body.severity;
      let startedAt = body.startedAt ? new Date(body.startedAt) : now;
      const detectedAt = body.detectedAt ? new Date(body.detectedAt) : now;

      if (body.sourceAlertId) {
        const [alert] = await db
          .select()
          .from(alerts)
          .where(eq(alerts.id, body.sourceAlertId))
          .limit(1);
        if (!alert) {
          throw new AppError(404, 'NOT_FOUND', 'Source alert tidak ditemukan');
        }
        assetId = assetId ?? alert.assetId;
        severity = alert.severity;
        if (!body.startedAt) {
          startedAt = alert.firstFiredAt;
        }
      }

      const [created] = await db
        .insert(incidents)
        .values({
          assetId,
          title: body.title,
          severity,
          category: body.category,
          status: 'open',
          startedAt,
          detectedAt,
          createdBy: request.auth?.user?.id ?? null,
          sourceAlertId: body.sourceAlertId ?? null,
        })
        .returning();

      if (created && body.sourceAlertId) {
        await db
          .update(alerts)
          .set({ incidentId: created.id, updatedAt: now })
          .where(eq(alerts.id, body.sourceAlertId));

        await db.insert(incidentEvents).values({
          incidentId: created.id,
          kind: 'alert_linked',
          body: `Insiden dibuat dari alert ${body.sourceAlertId}`,
          authorId: request.auth?.user?.id ?? null,
          at: now,
        });
      }

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'incident.create',
        entityType: 'incident',
        entityId: created?.id,
        diff: { title: body.title, sourceAlertId: body.sourceAlertId },
        ip: request.ip,
      });

      return reply.status(201).send({
        data: created
          ? { ...created, code: `INC-${String(created.number).padStart(4, '0')}` }
          : null,
      });
    },
  );

  app.patch(
    '/api/v1/incidents/:id',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Incidents'],
        summary: 'Perbarui status/catatan insiden (auto-resolve alert terkait saat resolved)',
        params: IdParamSchema,
        body: UpdateIncidentSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const body = UpdateIncidentSchema.parse(request.body);
      const [existing] = await db.select().from(incidents).where(eq(incidents.id, id)).limit(1);
      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'Insiden tidak ditemukan');
      }

      const now = new Date();
      const resolvedAt =
        body.status === 'resolved' && !existing.resolvedAt ? now : existing.resolvedAt;

      const [updated] = await db
        .update(incidents)
        .set({
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.severity !== undefined ? { severity: body.severity } : {}),
          ...(body.category !== undefined ? { category: body.category } : {}),
          ...(body.rootCause !== undefined ? { rootCause: body.rootCause } : {}),
          ...(body.resolutionNotes !== undefined ? { resolutionNotes: body.resolutionNotes } : {}),
          ...(body.followUpActions !== undefined ? { followUpActions: body.followUpActions } : {}),
          resolvedAt,
          updatedAt: now,
        })
        .where(eq(incidents.id, id))
        .returning();

      if (body.status && body.status !== existing.status) {
        await db.insert(incidentEvents).values({
          incidentId: id,
          kind: 'status_change',
          body: `Status berubah: ${existing.status} → ${body.status}`,
          authorId: request.auth?.user?.id ?? null,
          at: now,
        });
      }

      // Auto-resolve linked alert(s) on incident resolution (D5)
      if (body.status === 'resolved') {
        const alertConds = [eq(alerts.incidentId, id)];
        if (existing.sourceAlertId) {
          alertConds.push(eq(alerts.id, existing.sourceAlertId));
        }
        await db
          .update(alerts)
          .set({ state: 'resolved', resolvedAt: now, updatedAt: now })
          .where(or(...alertConds));
      }

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'incident.update',
        entityType: 'incident',
        entityId: id,
        diff: body,
        ip: request.ip,
      });

      return { data: updated };
    },
  );

  app.post(
    '/api/v1/incidents/:id/events',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Incidents'],
        summary: 'Tambah catatan timeline insiden',
        params: IdParamSchema,
        body: AddEventSchema,
      },
    },
    async (request, reply) => {
      const { id } = IdParamSchema.parse(request.params);
      const { body } = AddEventSchema.parse(request.body);
      const [existing] = await db
        .select({ id: incidents.id })
        .from(incidents)
        .where(eq(incidents.id, id))
        .limit(1);
      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'Insiden tidak ditemukan');
      }

      const [created] = await db
        .insert(incidentEvents)
        .values({
          incidentId: id,
          kind: 'note',
          body,
          authorId: request.auth?.user?.id ?? null,
        })
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'incident.event_add',
        entityType: 'incident',
        entityId: id,
        diff: { eventId: created?.id },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );
}
