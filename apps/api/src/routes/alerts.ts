import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, count, desc, eq, type Database } from '@infraops/db';
import { alerts, alertRoutes, maintenanceWindows, notificationChannels } from '@infraops/db';
import {
  ChannelConfigSchema,
  decryptSecret,
  dispatchNotification,
  encryptSecret,
  PaginationQuerySchema,
} from '@infraops/shared';
import { audit } from '../lib/audit.js';
import { AppError } from '../lib/errors.js';
import type { SseBroker } from '../lib/sse.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const AlertListQuerySchema = PaginationQuerySchema.extend({
  state: z.enum(['firing', 'acknowledged', 'resolved', 'suppressed']).optional(),
  severity: z.enum(['critical', 'warning', 'info']).optional(),
  source: z
    .enum([
      'monitor',
      'ssl',
      'metric',
      'backup',
      'log_rule',
      'firewall_review',
      'capacity_forecast',
      'eol',
      'cron',
      'action_item',
      'oncall_gap',
      'config_changed',
      'discovery',
      'warranty',
      'license',
      'maintenance_task',
    ])
    .optional(),
});

const CreateChannelSchema = z.object({
  name: z.string().trim().min(1).max(120),
  minSeverity: z.enum(['critical', 'warning', 'info']).default('warning'),
  isActive: z.boolean().default(true),
  config: ChannelConfigSchema,
});

const CreateMaintenanceSchema = z.object({
  name: z.string().trim().min(1).max(160),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  scope: z.enum(['all', 'asset', 'monitor']).default('all'),
  assetId: z.string().uuid().nullable().optional(),
  monitorId: z.string().uuid().nullable().optional(),
  suppressAlerts: z.boolean().default(true),
});

const IdParamSchema = z.object({ id: z.string().uuid() });

export function registerAlertRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
  secretKey: string,
  broker?: SseBroker,
) {
  app.get(
    '/api/v1/alerts',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Alerts'],
        summary: 'Daftar alert dengan filter status/severity/source',
        querystring: AlertListQuerySchema,
      },
    },
    async (request) => {
      const { page, page_size, state, severity, source } = AlertListQuerySchema.parse(
        request.query,
      );
      const offset = (page - 1) * page_size;
      const conds = [];
      if (state) conds.push(eq(alerts.state, state));
      if (severity) conds.push(eq(alerts.severity, severity));
      if (source) conds.push(eq(alerts.source, source));

      const where = conds.length > 0 ? and(...conds) : undefined;
      const [totalRow] = await db.select({ total: count() }).from(alerts).where(where);
      const rows = await db
        .select()
        .from(alerts)
        .where(where)
        .orderBy(desc(alerts.lastFiredAt))
        .limit(page_size)
        .offset(offset);

      return { data: rows, meta: { page, page_size, total: Number(totalRow?.total ?? 0) } };
    },
  );

  app.post(
    '/api/v1/alerts/:id/ack',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Alerts'],
        summary: 'Acknowledge alert',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [existing] = await db.select().from(alerts).where(eq(alerts.id, id)).limit(1);
      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'Alert tidak ditemukan');
      }

      const now = new Date();
      const [updated] = await db
        .update(alerts)
        .set({
          state: 'acknowledged',
          acknowledgedBy: request.auth?.user?.id ?? null,
          acknowledgedAt: now,
          updatedAt: now,
        })
        .where(eq(alerts.id, id))
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'alert.ack',
        entityType: 'alert',
        entityId: id,
        ip: request.ip,
      });
      broker?.publish('alert.updated', { alertId: id, action: 'ack' });

      return { data: updated };
    },
  );

  app.post(
    '/api/v1/alerts/:id/resolve',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Alerts'],
        summary: 'Resolve alert secara manual',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [existing] = await db.select().from(alerts).where(eq(alerts.id, id)).limit(1);
      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'Alert tidak ditemukan');
      }

      const now = new Date();
      const [updated] = await db
        .update(alerts)
        .set({
          state: 'resolved',
          resolvedAt: now,
          updatedAt: now,
        })
        .where(eq(alerts.id, id))
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'alert.resolve',
        entityType: 'alert',
        entityId: id,
        ip: request.ip,
      });
      broker?.publish('alert.updated', { alertId: id, action: 'resolve' });

      return { data: updated };
    },
  );

  app.get(
    '/api/v1/notification-channels',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Notification Channels'],
        summary: 'Daftar channel notifikasi (tanpa secret)',
      },
    },
    async () => {
      const rows = await db
        .select({
          id: notificationChannels.id,
          name: notificationChannels.name,
          type: notificationChannels.type,
          minSeverity: notificationChannels.minSeverity,
          isActive: notificationChannels.isActive,
          createdAt: notificationChannels.createdAt,
        })
        .from(notificationChannels)
        .orderBy(desc(notificationChannels.createdAt));

      return { data: rows };
    },
  );

  app.post(
    '/api/v1/notification-channels',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Notification Channels'],
        summary: 'Tambah channel notifikasi (config dienkripsi AES-256-GCM)',
        body: CreateChannelSchema,
      },
    },
    async (request, reply) => {
      const body = CreateChannelSchema.parse(request.body);
      const configEnc = encryptSecret(JSON.stringify(body.config), secretKey);

      const [created] = await db
        .insert(notificationChannels)
        .values({
          name: body.name,
          type: body.config.type,
          configEnc,
          minSeverity: body.minSeverity,
          isActive: body.isActive,
        })
        .returning({
          id: notificationChannels.id,
          name: notificationChannels.name,
          type: notificationChannels.type,
          minSeverity: notificationChannels.minSeverity,
          isActive: notificationChannels.isActive,
          createdAt: notificationChannels.createdAt,
        });

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'notification_channel.create',
        entityType: 'notification_channel',
        entityId: created?.id,
        diff: { name: body.name, type: body.config.type },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );

  app.post(
    '/api/v1/notification-channels/:id/test',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Notification Channels'],
        summary: 'Kirim notifikasi test ke channel',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [channel] = await db
        .select()
        .from(notificationChannels)
        .where(eq(notificationChannels.id, id))
        .limit(1);
      if (!channel) {
        throw new AppError(404, 'NOT_FOUND', 'Channel tidak ditemukan');
      }

      const config = ChannelConfigSchema.parse(
        JSON.parse(decryptSecret(channel.configEnc, secretKey)),
      );
      await dispatchNotification(
        config,
        {
          kind: 'test',
          severity: 'info',
          title: `Test Notifikasi (${channel.name})`,
          body: 'Pesan test dari InfraOps Hub berhasil dikirim.',
        },
        { retries: 1 },
      );

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'notification_channel.test',
        entityType: 'notification_channel',
        entityId: id,
        ip: request.ip,
      });

      return { ok: true };
    },
  );

  app.delete(
    '/api/v1/notification-channels/:id',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Notification Channels'],
        summary: 'Hapus channel notifikasi',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      await db.delete(notificationChannels).where(eq(notificationChannels.id, id));
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'notification_channel.delete',
        entityType: 'notification_channel',
        entityId: id,
        ip: request.ip,
      });
      return { ok: true };
    },
  );

  app.get(
    '/api/v1/maintenance-windows',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Maintenance'],
        summary: 'Daftar maintenance windows',
      },
    },
    async () => {
      const rows = await db
        .select()
        .from(maintenanceWindows)
        .orderBy(desc(maintenanceWindows.startsAt));
      return { data: rows };
    },
  );

  app.post(
    '/api/v1/maintenance-windows',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Maintenance'],
        summary: 'Buat maintenance window',
        body: CreateMaintenanceSchema,
      },
    },
    async (request, reply) => {
      const body = CreateMaintenanceSchema.parse(request.body);
      const startsAt = new Date(body.startsAt);
      const endsAt = new Date(body.endsAt);
      if (endsAt <= startsAt) {
        throw new AppError(400, 'VALIDATION_ERROR', 'endsAt harus lebih besar dari startsAt');
      }

      const [created] = await db
        .insert(maintenanceWindows)
        .values({
          name: body.name,
          startsAt,
          endsAt,
          scope: body.scope,
          assetId: body.assetId ?? null,
          monitorId: body.monitorId ?? null,
          suppressAlerts: body.suppressAlerts,
          createdBy: request.auth?.user?.id ?? null,
        })
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'maintenance_window.create',
        entityType: 'maintenance_window',
        entityId: created?.id,
        diff: { name: body.name, scope: body.scope },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );

  app.delete(
    '/api/v1/maintenance-windows/:id',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Maintenance'],
        summary: 'Hapus maintenance window',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      await db.delete(maintenanceWindows).where(eq(maintenanceWindows.id, id));
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'maintenance_window.delete',
        entityType: 'maintenance_window',
        entityId: id,
        ip: request.ip,
      });
      return { ok: true };
    },
  );

  const CreateAlertRouteSchema = z.object({
    channelId: z.string().uuid(),
    match: z.record(z.unknown()).default({}),
  });

  app.get(
    '/api/v1/alert-routes',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Alerts'], summary: 'Daftar aturan routing alert ke channel' },
    },
    async () => {
      const rows = await db.select().from(alertRoutes);
      return { data: rows };
    },
  );

  app.post(
    '/api/v1/alert-routes',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Alerts'],
        summary: 'Tambah aturan routing alert',
        body: CreateAlertRouteSchema,
      },
    },
    async (request, reply) => {
      const body = CreateAlertRouteSchema.parse(request.body);
      const [created] = await db
        .insert(alertRoutes)
        .values({ channelId: body.channelId, match: body.match })
        .returning();
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'alert_route.create',
        entityType: 'alert_route',
        entityId: created?.id,
        diff: body,
        ip: request.ip,
      });
      return reply.status(201).send({ data: created });
    },
  );

  app.delete(
    '/api/v1/alert-routes/:id',
    {
      preHandler: [auth.requireRole('admin')],
      schema: { tags: ['Alerts'], summary: 'Hapus aturan routing alert', params: IdParamSchema },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      await db.delete(alertRoutes).where(eq(alertRoutes.id, id));
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'alert_route.delete',
        entityType: 'alert_route',
        entityId: id,
        ip: request.ip,
      });
      return { ok: true };
    },
  );
}
