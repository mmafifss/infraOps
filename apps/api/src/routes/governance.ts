import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { asc, desc, eq, type Database } from '@infraops/db';
import { assets, licenses, maintenanceTasks } from '@infraops/db';
import { decryptSecret, encryptSecret, getPreviousCronOccurrence, isValidCronExpression } from '@infraops/shared';
import { audit } from '../lib/audit.js';
import { AppError } from '../lib/errors.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const CreateLicenseSchema = z.object({
  assetId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(160),
  vendor: z.string().trim().max(120).nullable().optional(),
  licenseKey: z.string().trim().max(500).nullable().optional(),
  seats: z.number().int().min(1).default(1),
  expiryDate: z.string().datetime().nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
});

const CreateMaintenanceTaskSchema = z.object({
  assetId: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  recurrenceCron: z
    .string()
    .trim()
    .refine((c) => isValidCronExpression(c), 'Ekspresi cron tidak valid')
    .nullable()
    .optional(),
  nextDueAt: z.string().datetime(),
  assigneeId: z.string().uuid().nullable().optional(),
});

const IdParamSchema = z.object({ id: z.string().uuid() });

export function registerGovernanceRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
  secretKey: string,
) {
  app.get(
    '/api/v1/licenses',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Licenses'],
        summary: 'Daftar lisensi software (licenseKey tersembunyi untuk non-admin)',
      },
    },
    async () => {
      const rows = await db
        .select({
          id: licenses.id,
          assetId: licenses.assetId,
          assetHostname: assets.hostname,
          name: licenses.name,
          vendor: licenses.vendor,
          seats: licenses.seats,
          expiryDate: licenses.expiryDate,
          notes: licenses.notes,
          createdAt: licenses.createdAt,
        })
        .from(licenses)
        .leftJoin(assets, eq(licenses.assetId, assets.id))
        .orderBy(desc(licenses.createdAt));

      return { data: rows };
    },
  );

  app.get(
    '/api/v1/licenses/:id/key',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Licenses'],
        summary: 'Lihat license_key (admin only per B5)',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [row] = await db.select().from(licenses).where(eq(licenses.id, id)).limit(1);
      if (!row) throw new AppError(404, 'NOT_FOUND', 'Lisensi tidak ditemukan');

      return {
        data: {
          id: row.id,
          licenseKey: row.licenseKeyEnc ? decryptSecret(row.licenseKeyEnc, secretKey) : null,
        },
      };
    },
  );

  app.post(
    '/api/v1/licenses',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Licenses'],
        summary: 'Tambah lisensi software (licenseKey dienkripsi AES-256-GCM)',
        body: CreateLicenseSchema,
      },
    },
    async (request, reply) => {
      const body = CreateLicenseSchema.parse(request.body);
      const licenseKeyEnc = body.licenseKey ? encryptSecret(body.licenseKey, secretKey) : null;

      const [created] = await db
        .insert(licenses)
        .values({
          assetId: body.assetId ?? null,
          name: body.name,
          vendor: body.vendor ?? null,
          licenseKeyEnc,
          seats: body.seats,
          expiryDate: body.expiryDate ? new Date(body.expiryDate) : null,
          notes: body.notes ?? null,
        })
        .returning({
          id: licenses.id,
          assetId: licenses.assetId,
          name: licenses.name,
          vendor: licenses.vendor,
          seats: licenses.seats,
          expiryDate: licenses.expiryDate,
          notes: licenses.notes,
          createdAt: licenses.createdAt,
        });

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'license.create',
        entityType: 'license',
        entityId: created?.id,
        diff: { name: body.name, seats: body.seats },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );

  app.delete(
    '/api/v1/licenses/:id',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Licenses'],
        summary: 'Hapus lisensi (admin)',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      await db.delete(licenses).where(eq(licenses.id, id));
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'license.delete',
        entityType: 'license',
        entityId: id,
        ip: request.ip,
      });
      return { ok: true };
    },
  );

  app.get(
    '/api/v1/maintenance-tasks',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Maintenance Tasks'],
        summary: 'Daftar jadwal maintenance aset',
      },
    },
    async () => {
      const rows = await db
        .select({
          id: maintenanceTasks.id,
          assetId: maintenanceTasks.assetId,
          assetHostname: assets.hostname,
          title: maintenanceTasks.title,
          recurrenceCron: maintenanceTasks.recurrenceCron,
          nextDueAt: maintenanceTasks.nextDueAt,
          lastDoneAt: maintenanceTasks.lastDoneAt,
          assigneeId: maintenanceTasks.assigneeId,
        })
        .from(maintenanceTasks)
        .innerJoin(assets, eq(maintenanceTasks.assetId, assets.id))
        .orderBy(asc(maintenanceTasks.nextDueAt));
      return { data: rows };
    },
  );

  app.post(
    '/api/v1/maintenance-tasks',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Maintenance Tasks'],
        summary: 'Buat jadwal maintenance aset',
        body: CreateMaintenanceTaskSchema,
      },
    },
    async (request, reply) => {
      const body = CreateMaintenanceTaskSchema.parse(request.body);
      const [created] = await db
        .insert(maintenanceTasks)
        .values({
          assetId: body.assetId,
          title: body.title,
          recurrenceCron: body.recurrenceCron ?? null,
          nextDueAt: new Date(body.nextDueAt),
          assigneeId: body.assigneeId ?? null,
        })
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'maintenance_task.create',
        entityType: 'maintenance_task',
        entityId: created?.id,
        diff: { title: body.title, nextDueAt: body.nextDueAt },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );

  app.post(
    '/api/v1/maintenance-tasks/:id/done',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Maintenance Tasks'],
        summary: 'Tandai jadwal maintenance selesai',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [task] = await db
        .select()
        .from(maintenanceTasks)
        .where(eq(maintenanceTasks.id, id))
        .limit(1);
      if (!task) throw new AppError(404, 'NOT_FOUND', 'Maintenance task tidak ditemukan');

      const now = new Date();
      let nextDueAt = task.nextDueAt;
      if (task.recurrenceCron) {
        try {
          const prev = getPreviousCronOccurrence(task.recurrenceCron, 'Asia/Jakarta', new Date(now.getTime() + 31 * 86_400_000));
          if (prev > now) nextDueAt = prev;
        } catch {
          nextDueAt = new Date(now.getTime() + 30 * 86_400_000);
        }
      } else {
        nextDueAt = new Date(now.getTime() + 30 * 86_400_000);
      }

      const [updated] = await db
        .update(maintenanceTasks)
        .set({ lastDoneAt: now, nextDueAt, updatedAt: now })
        .where(eq(maintenanceTasks.id, id))
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'maintenance_task.done',
        entityType: 'maintenance_task',
        entityId: id,
        diff: { lastDoneAt: now.toISOString(), nextDueAt: nextDueAt.toISOString() },
        ip: request.ip,
      });

      return { data: updated };
    },
  );
}
