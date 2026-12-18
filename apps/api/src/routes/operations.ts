import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, desc, eq, gte, lte, type Database } from '@infraops/db';
import {
  actionItems,
  assets,
  capacityForecasts,
  changeAssets,
  changes,
  cronMonitors,
  cronRuns,
  eolCycles,
  eolProducts,
  incidentEvents,
  incidents,
  lifecycleFindings,
  maintenanceWindows,
  postmortems,
} from '@infraops/db';
import { isValidCronExpression } from '@infraops/shared';
import { audit } from '../lib/audit.js';
import { AppError } from '../lib/errors.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const AcceptRiskSchema = z.object({
  reason: z.string().trim().min(3).max(1000),
});

const CreateCronMonitorSchema = z
  .object({
    assetId: z.string().uuid().nullable().optional(),
    name: z.string().trim().min(1).max(160),
    scheduleCron: z.string().trim().min(1),
    timezone: z.string().trim().default('Asia/Jakarta'),
    graceMinutes: z.number().int().min(1).max(1440).default(30),
    maxDurationSeconds: z.number().int().min(10).max(86400).default(3600),
  })
  .refine((d) => isValidCronExpression(d.scheduleCron, d.timezone), {
    message: 'Cron expression atau timezone tidak valid',
    path: ['scheduleCron'],
  });

const CronWebhookSchema = z.object({
  monitor_id: z.string().uuid(),
  event: z.enum(['start', 'finish', 'fail']),
  exit_code: z.number().int().optional(),
  output_tail: z.string().max(2048).optional(),
});

const CreateChangeSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(4000).nullable().optional(),
  assetId: z.string().uuid().nullable().optional(),
  assetIds: z.array(z.string().uuid()).optional(),
  serviceId: z.string().uuid().nullable().optional(),
  type: z.enum(['standard', 'normal', 'emergency']).default('normal'),
  risk: z.enum(['low', 'medium', 'high']).default('low'),
  plannedStart: z.string().datetime(),
  plannedEnd: z.string().datetime(),
  rollbackPlan: z.string().trim().min(1).max(4000),
});

const TransitionChangeSchema = z.object({
  status: z.enum(['approved', 'in_progress', 'completed', 'failed', 'rolled_back', 'cancelled']),
  outcomeNotes: z.string().max(2000).optional(),
});

const CreatePostmortemSchema = z.object({
  incidentId: z.string().uuid(),
  summary: z.string().trim().min(1).max(4000),
  impact: z.string().trim().min(1).max(2000),
  rootCause: z.string().trim().min(1).max(4000),
  whatWentWell: z.string().max(4000).default(''),
  whatWentWrong: z.string().max(4000).default(''),
  lessons: z.string().max(4000).default(''),
});

const CreateActionItemSchema = z.object({
  postmortemId: z.string().uuid().nullable().optional(),
  incidentId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(200),
  ownerId: z.string().uuid().nullable().optional(),
  dueDate: z.string().datetime(),
  priority: z.enum(['low', 'medium', 'high']).default('medium'),
});

const IdParamSchema = z.object({ id: z.string().uuid() });

export function registerOperationsRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
) {
  // 5A: Capacity & Lifecycle
  app.get(
    '/api/v1/capacity/forecasts',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Capacity'], summary: 'Daftar proyeksi kapasitas disk/RAM/CPU' },
    },
    async () => {
      const rows = await db
        .select({
          id: capacityForecasts.id,
          assetId: capacityForecasts.assetId,
          assetHostname: assets.hostname,
          metric: capacityForecasts.metric,
          mount: capacityForecasts.mount,
          slopePerDay: capacityForecasts.slopePerDay,
          rSquared: capacityForecasts.rSquared,
          projectedFullAt: capacityForecasts.projectedFullAt,
          computedAt: capacityForecasts.computedAt,
        })
        .from(capacityForecasts)
        .innerJoin(assets, eq(capacityForecasts.assetId, assets.id))
        .orderBy(desc(capacityForecasts.computedAt));
      return { data: rows };
    },
  );

  app.get(
    '/api/v1/lifecycle/findings',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Lifecycle'], summary: 'Daftar temuan OS EOL & garansi habis' },
    },
    async () => {
      const rows = await db
        .select({
          id: lifecycleFindings.id,
          assetId: lifecycleFindings.assetId,
          assetHostname: assets.hostname,
          assetOs: assets.os,
          kind: lifecycleFindings.kind,
          eolDate: lifecycleFindings.eolDate,
          state: lifecycleFindings.state,
          acceptedReason: lifecycleFindings.acceptedReason,
          detectedAt: lifecycleFindings.detectedAt,
        })
        .from(lifecycleFindings)
        .innerJoin(assets, eq(lifecycleFindings.assetId, assets.id))
        .orderBy(desc(lifecycleFindings.detectedAt));
      return { data: rows };
    },
  );

  app.post(
    '/api/v1/lifecycle/findings/:id/accept-risk',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Lifecycle'],
        summary: 'Terima risiko (accept risk) temuan EOL dengan alasan wajib',
        params: IdParamSchema,
        body: AcceptRiskSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const { reason } = AcceptRiskSchema.parse(request.body);

      const [updated] = await db
        .update(lifecycleFindings)
        .set({
          state: 'accepted_risk',
          acceptedBy: request.auth?.user?.id ?? null,
          acceptedReason: reason,
        })
        .where(eq(lifecycleFindings.id, id))
        .returning();
      if (!updated) throw new AppError(404, 'NOT_FOUND', 'Temuan lifecycle tidak ditemukan');

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'lifecycle.accept_risk',
        entityType: 'lifecycle_finding',
        entityId: id,
        diff: { reason },
        ip: request.ip,
      });

      return { data: updated };
    },
  );

  // 5B: Cron Monitors
  app.get(
    '/api/v1/cron-monitors',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Cron Monitors'], summary: 'Daftar cron monitors generik' },
    },
    async () => {
      const rows = await db.select().from(cronMonitors).orderBy(desc(cronMonitors.createdAt));
      return { data: rows };
    },
  );

  app.post(
    '/api/v1/cron-monitors',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: { tags: ['Cron Monitors'], summary: 'Buat cron monitor', body: CreateCronMonitorSchema },
    },
    async (request, reply) => {
      const body = CreateCronMonitorSchema.parse(request.body);
      const [created] = await db.insert(cronMonitors).values(body).returning();
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'cron_monitor.create',
        entityType: 'cron_monitor',
        entityId: created?.id,
        diff: { name: body.name },
        ip: request.ip,
      });
      return reply.status(201).send({ data: created });
    },
  );

  app.post(
    '/api/v1/webhooks/cron',
    {
      preHandler: [auth.requireScope('cron', 'api')],
      schema: { tags: ['Cron Monitors'], summary: 'Webhook status cron job', body: CronWebhookSchema },
    },
    async (request, reply) => {
      const body = CronWebhookSchema.parse(request.body);
      const now = new Date();
      if (body.event === 'start') {
        const [created] = await db
          .insert(cronRuns)
          .values({ monitorId: body.monitor_id, status: 'running', startedAt: now, reportedAt: now })
          .returning();
        return reply.status(201).send({ data: created });
      }
      const status = body.event === 'fail' || (body.exit_code ?? 0) !== 0 ? 'failed' : 'success';
      const [created] = await db
        .insert(cronRuns)
        .values({
          monitorId: body.monitor_id,
          status,
          exitCode: body.exit_code ?? (status === 'success' ? 0 : 1),
          outputTail: body.output_tail ?? null,
          finishedAt: now,
          reportedAt: now,
        })
        .returning();
      return reply.status(201).send({ data: created });
    },
  );

  // 5B: Changes
  app.get(
    '/api/v1/changes',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Changes'], summary: 'Daftar change requests' },
    },
    async () => {
      const rows = await db.select().from(changes).orderBy(desc(changes.plannedStart));
      return { data: rows };
    },
  );

  app.get(
    '/api/v1/changes/metrics',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Changes'], summary: 'Change failure rate KPI' },
    },
    async () => {
      const all = await db.select().from(changes);
      const finished = all.filter((c) =>
        ['completed', 'failed', 'rolled_back'].includes(c.status),
      );
      const failed = finished.filter((c) => ['failed', 'rolled_back'].includes(c.status));
      const failureRatePct =
        finished.length > 0 ? Math.round((failed.length / finished.length) * 1000) / 10 : 0;
      return { data: { total: all.length, finished: finished.length, failed: failed.length, failureRatePct } };
    },
  );

  app.post(
    '/api/v1/changes',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: { tags: ['Changes'], summary: 'Buat change request', body: CreateChangeSchema },
    },
    async (request, reply) => {
      const body = CreateChangeSchema.parse(request.body);
      const plannedStart = new Date(body.plannedStart);
      const plannedEnd = new Date(body.plannedEnd);
      if (plannedEnd <= plannedStart) {
        throw new AppError(400, 'VALIDATION_ERROR', 'plannedEnd harus setelah plannedStart');
      }

      // Check overlapping maintenance windows on same asset (D5-4)
      let overlapWarning = false;
      if (body.assetId) {
        const overlapping = await db
          .select({ id: maintenanceWindows.id })
          .from(maintenanceWindows)
          .where(
            and(
              eq(maintenanceWindows.assetId, body.assetId),
              lte(maintenanceWindows.startsAt, plannedEnd),
              gte(maintenanceWindows.endsAt, plannedStart),
            ),
          )
          .limit(1);
        overlapWarning = overlapping.length > 0;
      }

      const [created] = await db
        .insert(changes)
        .values({
          title: body.title,
          description: body.description ?? null,
          assetId: body.assetId ?? null,
          serviceId: body.serviceId ?? null,
          type: body.type,
          risk: body.risk,
          plannedStart,
          plannedEnd,
          rollbackPlan: body.rollbackPlan,
          status: 'draft',
          needsReview: body.type === 'emergency',
          requestedBy: request.auth?.user?.id ?? null,
        })
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'change.create',
        entityType: 'change',
        entityId: created?.id,
        diff: { title: body.title, type: body.type, risk: body.risk },
        ip: request.ip,
      });

      if (created && body.assetIds && body.assetIds.length > 0) {
        await db
          .insert(changeAssets)
          .values(body.assetIds.map((aid) => ({ changeId: created.id, assetId: aid })))
          .onConflictDoNothing();
      }

      return reply.status(201).send({
        data: created ? { ...created, code: `CHG-${String(created.number).padStart(4, '0')}` } : null,
        meta: { overlapWarning },
      });
    },
  );

  app.post(
    '/api/v1/changes/:id/transition',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Changes'],
        summary: 'Transisi status change (approver ≠ requester untuk normal/high, auto maintenance window)',
        params: IdParamSchema,
        body: TransitionChangeSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const body = TransitionChangeSchema.parse(request.body);
      const [chg] = await db.select().from(changes).where(eq(changes.id, id)).limit(1);
      if (!chg) throw new AppError(404, 'NOT_FOUND', 'Change tidak ditemukan');

      const actorId = request.auth?.user?.id;
      if (
        body.status === 'approved' &&
        (chg.type === 'normal' || chg.risk === 'high') &&
        chg.requestedBy &&
        actorId === chg.requestedBy
      ) {
        throw new AppError(
          403,
          'SELF_APPROVAL_FORBIDDEN',
          'Requester tidak dapat menyetujui change normal/high-risk sendiri',
        );
      }

      if (body.status === 'in_progress' && chg.status === 'draft' && chg.type !== 'emergency') {
        throw new AppError(400, 'VALIDATION_ERROR', 'Change non-emergency harus di-approve dulu');
      }

      const now = new Date();
      const [updated] = await db
        .update(changes)
        .set({
          status: body.status,
          ...(body.status === 'approved' ? { approvedBy: actorId ?? null } : {}),
          ...(body.status === 'in_progress' ? { actualStart: now } : {}),
          ...(body.status === 'completed' || body.status === 'failed' || body.status === 'rolled_back'
            ? { actualEnd: now }
            : {}),
          ...(body.outcomeNotes !== undefined ? { outcomeNotes: body.outcomeNotes } : {}),
          updatedAt: now,
        })
        .where(eq(changes.id, id))
        .returning();

      // Auto maintenance window on in_progress (D5-4)
      if (body.status === 'in_progress' && chg.assetId) {
        await db.insert(maintenanceWindows).values({
          name: `CHG-${String(chg.number).padStart(4, '0')}: ${chg.title}`,
          startsAt: now,
          endsAt: chg.plannedEnd > now ? chg.plannedEnd : new Date(now.getTime() + 2 * 3_600_000),
          scope: 'asset',
          assetId: chg.assetId,
          suppressAlerts: true,
          createdBy: actorId ?? null,
        });
      }

      await audit(db, {
        actorUserId: actorId,
        action: `change.${body.status}`,
        entityType: 'change',
        entityId: id,
        ip: request.ip,
      });

      return { data: updated };
    },
  );

  // 5B: Postmortems & Action Items
  app.get(
    '/api/v1/postmortems',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Postmortems'], summary: 'Daftar postmortem blameless' },
    },
    async () => {
      const rows = await db.select().from(postmortems).orderBy(desc(postmortems.createdAt));
      return { data: rows };
    },
  );

  app.post(
    '/api/v1/postmortems',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Postmortems'],
        summary: 'Buat postmortem untuk insiden resolved (pre-fill timeline dari incident_events)',
        body: CreatePostmortemSchema,
      },
    },
    async (request, reply) => {
      const body = CreatePostmortemSchema.parse(request.body);
      const [inc] = await db
        .select()
        .from(incidents)
        .where(eq(incidents.id, body.incidentId))
        .limit(1);
      if (!inc) throw new AppError(404, 'NOT_FOUND', 'Insiden tidak ditemukan');
      if (inc.status !== 'resolved') {
        throw new AppError(400, 'VALIDATION_ERROR', 'Postmortem hanya dapat dibuat untuk insiden resolved');
      }

      const events = await db
        .select()
        .from(incidentEvents)
        .where(eq(incidentEvents.incidentId, inc.id));
      const timelineMd = events
        .map((e) => `- **${e.at.toISOString()}** [${e.kind}]: ${e.body}`)
        .join('\n');

      const [created] = await db
        .insert(postmortems)
        .values({
          incidentId: body.incidentId,
          summary: body.summary,
          impact: body.impact,
          timelineMd,
          rootCause: body.rootCause,
          whatWentWell: body.whatWentWell,
          whatWentWrong: body.whatWentWrong,
          lessons: body.lessons,
          authorId: request.auth?.user?.id ?? null,
        })
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'postmortem.create',
        entityType: 'postmortem',
        entityId: created?.id,
        diff: { incidentId: body.incidentId },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );

  app.get(
    '/api/v1/action-items',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Postmortems'], summary: 'Daftar action items (filter mine=true)' },
    },
    async (request) => {
      const mine = (request.query as { mine?: string }).mine === 'true';
      const userId = request.auth?.user?.id;
      const rows =
        mine && userId
          ? await db
              .select()
              .from(actionItems)
              .where(eq(actionItems.ownerId, userId))
              .orderBy(actionItems.dueDate)
          : await db.select().from(actionItems).orderBy(actionItems.dueDate);
      return { data: rows };
    },
  );

  app.post(
    '/api/v1/action-items',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: { tags: ['Postmortems'], summary: 'Buat action item', body: CreateActionItemSchema },
    },
    async (request, reply) => {
      const body = CreateActionItemSchema.parse(request.body);
      const [created] = await db
        .insert(actionItems)
        .values({
          postmortemId: body.postmortemId ?? null,
          incidentId: body.incidentId ?? null,
          title: body.title,
          ownerId: body.ownerId ?? request.auth?.user?.id ?? null,
          dueDate: new Date(body.dueDate),
          priority: body.priority,
        })
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'action_item.create',
        entityType: 'action_item',
        entityId: created?.id,
        diff: { title: body.title, priority: body.priority },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );

  app.patch(
    '/api/v1/action-items/:id',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Postmortems'],
        summary: 'Ubah status action item',
        params: IdParamSchema,
        body: z.object({ status: z.enum(['open', 'in_progress', 'done', 'wont_do']) }),
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const { status } = request.body as { status: 'open' | 'in_progress' | 'done' | 'wont_do' };
      const [updated] = await db
        .update(actionItems)
        .set({ status, updatedAt: new Date() })
        .where(eq(actionItems.id, id))
        .returning();
      if (!updated) throw new AppError(404, 'NOT_FOUND', 'Action item tidak ditemukan');

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'action_item.update',
        entityType: 'action_item',
        entityId: id,
        diff: { status },
        ip: request.ip,
      });
      return { data: updated };
    },
  );

  app.post(
    '/api/v1/lifecycle/sync-eol',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Lifecycle'],
        summary: 'Sinkronkan data EOL dari endoflife.date secara manual',
        body: z.object({ slug: z.string().trim().min(1).max(80).optional() }).optional(),
      },
    },
    async (request) => {
      const body = (request.body ?? {}) as { slug?: string };
      const slugs = body.slug
        ? [body.slug]
        : (
            await db.selectDistinct({ slug: assets.osProductSlug }).from(assets)
          )
            .map((r) => r.slug)
            .filter((s): s is string => Boolean(s));

      let synced = 0;
      for (const slug of slugs) {
        try {
          const res = await fetch(`https://endoflife.date/api/${encodeURIComponent(slug)}.json`, {
            signal: AbortSignal.timeout(10_000),
          });
          if (!res.ok) continue;
          const cycles = (await res.json()) as Array<{
            cycle: string | number;
            releaseDate?: string | false;
            eol?: string | boolean;
            lts?: boolean;
            latest?: string;
          }>;
          const [prod] = await db
            .insert(eolProducts)
            .values({ slug, name: slug, syncedAt: new Date() })
            .onConflictDoUpdate({ target: eolProducts.slug, set: { syncedAt: new Date() } })
            .returning();
          if (!prod) continue;
          for (const c of cycles) {
            const eolDate =
              typeof c.eol === 'string' && /^\d{4}-\d{2}-\d{2}/.test(c.eol) ? new Date(c.eol) : null;
            const releaseDate =
              typeof c.releaseDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(c.releaseDate)
                ? new Date(c.releaseDate)
                : null;
            await db
              .insert(eolCycles)
              .values({
                productId: prod.id,
                cycle: String(c.cycle),
                releaseDate,
                eolDate,
                lts: Boolean(c.lts),
                latestVersion: c.latest ?? null,
              })
              .onConflictDoUpdate({
                target: [eolCycles.productId, eolCycles.cycle],
                set: { releaseDate, eolDate, lts: Boolean(c.lts), latestVersion: c.latest ?? null },
              });
          }
          synced++;
        } catch {
          // ignore unreachable upstream
        }
      }

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'lifecycle.sync_eol',
        entityType: 'eol_product',
        diff: { slugs, synced },
        ip: request.ip,
      });

      return { data: { requested: slugs.length, synced } };
    },
  );
}
