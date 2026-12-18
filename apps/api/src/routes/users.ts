import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { count, desc, eq, ilike, or } from '@infraops/db';
import type { Database } from '@infraops/db';
import { users, userNotificationPrefs } from '@infraops/db';
import { decryptSecret, encryptSecret, PaginationQuerySchema } from '@infraops/shared';
import { hashPassword } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { AppError } from '../lib/errors.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const CreateUserSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email(),
  password: z.string().min(8).max(128),
  role: z.enum(['admin', 'operator', 'viewer']).default('viewer'),
  isActive: z.boolean().default(true),
  require2fa: z.boolean().default(false),
});

const UpdateUserSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  role: z.enum(['admin', 'operator', 'viewer']).optional(),
  isActive: z.boolean().optional(),
  require2fa: z.boolean().optional(),
  password: z.string().min(8).max(128).optional(),
  unlock: z.boolean().optional(),
});

const NotificationPrefsSchema = z.object({
  telegramChatId: z.string().trim().max(100).optional().nullable(),
  emailOverride: z.string().trim().email().optional().nullable(),
});

const IdParamSchema = z.object({ id: z.string().uuid() });

export function registerUserRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
  secretKey?: string,
) {
  app.get(
    '/api/v1/users',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Users'],
        summary: 'Daftar pengguna (admin)',
        querystring: PaginationQuerySchema,
      },
    },
    async (request) => {
      const { page, page_size, q } = PaginationQuerySchema.parse(request.query);
      const offset = (page - 1) * page_size;
      const whereClause = q
        ? or(ilike(users.name, `%${q}%`), ilike(users.email, `%${q}%`))
        : undefined;

      const [totalRow] = await db.select({ total: count() }).from(users).where(whereClause);
      const rows = await db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          role: users.role,
          isActive: users.isActive,
          totpEnabled: users.totpEnabled,
          require2fa: users.require2fa,
          failedLoginCount: users.failedLoginCount,
          lockedUntil: users.lockedUntil,
          lastLoginAt: users.lastLoginAt,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(whereClause)
        .orderBy(desc(users.createdAt))
        .limit(page_size)
        .offset(offset);

      return { data: rows, meta: { page, page_size, total: Number(totalRow?.total ?? 0) } };
    },
  );

  app.post(
    '/api/v1/users',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Users'],
        summary: 'Buat pengguna baru (admin)',
        body: CreateUserSchema,
      },
    },
    async (request, reply) => {
      const body = CreateUserSchema.parse(request.body);
      const email = body.email.toLowerCase();

      const [existing] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      if (existing) {
        throw new AppError(409, 'CONFLICT', 'Email sudah terdaftar');
      }

      const passwordHash = await hashPassword(body.password);
      const [created] = await db
        .insert(users)
        .values({
          name: body.name,
          email,
          passwordHash,
          role: body.role,
          isActive: body.isActive,
          require2fa: body.require2fa,
        })
        .returning({
          id: users.id,
          name: users.name,
          email: users.email,
          role: users.role,
          isActive: users.isActive,
          require2fa: users.require2fa,
          createdAt: users.createdAt,
        });

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'user.create',
        entityType: 'user',
        entityId: created?.id,
        diff: { email, role: body.role },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );

  app.patch(
    '/api/v1/users/:id',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Users'],
        summary: 'Ubah pengguna (admin)',
        params: IdParamSchema,
        body: UpdateUserSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const body = UpdateUserSchema.parse(request.body);

      const [existing] = await db.select().from(users).where(eq(users.id, id)).limit(1);
      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'Pengguna tidak ditemukan');
      }

      const updates: Partial<typeof users.$inferInsert> = {
        updatedAt: new Date(),
      };
      if (body.name !== undefined) updates.name = body.name;
      if (body.role !== undefined) updates.role = body.role;
      if (body.isActive !== undefined) updates.isActive = body.isActive;
      if (body.require2fa !== undefined) updates.require2fa = body.require2fa;
      if (body.password !== undefined) updates.passwordHash = await hashPassword(body.password);
      if (body.unlock) {
        updates.failedLoginCount = 0;
        updates.lockedUntil = null;
      }

      const [updated] = await db
        .update(users)
        .set(updates)
        .where(eq(users.id, id))
        .returning({
          id: users.id,
          name: users.name,
          email: users.email,
          role: users.role,
          isActive: users.isActive,
          totpEnabled: users.totpEnabled,
          require2fa: users.require2fa,
          lockedUntil: users.lockedUntil,
          updatedAt: users.updatedAt,
        });

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'user.update',
        entityType: 'user',
        entityId: id,
        diff: {
          name: body.name,
          role: body.role,
          isActive: body.isActive,
          require2fa: body.require2fa,
          passwordChanged: body.password !== undefined,
          unlocked: body.unlock ?? false,
        },
        ip: request.ip,
      });

      return { data: updated };
    },
  );

  app.get(
    '/api/v1/me/notification-prefs',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Users'], summary: 'Preferensi notifikasi personal on-call' },
    },
    async (request) => {
      const userId = request.auth?.user?.id;
      if (!userId) throw new AppError(401, 'UNAUTHORIZED', 'Butuh sesi pengguna');
      const [row] = await db
        .select()
        .from(userNotificationPrefs)
        .where(eq(userNotificationPrefs.userId, userId))
        .limit(1);
      let telegramChatId: string | null = null;
      if (row?.telegramChatIdEnc && secretKey) {
        try {
          telegramChatId = decryptSecret(row.telegramChatIdEnc, secretKey);
        } catch {
          telegramChatId = null;
        }
      }
      return {
        data: {
          telegramChatId,
          emailOverride: row?.emailOverride ?? null,
        },
      };
    },
  );

  app.put(
    '/api/v1/me/notification-prefs',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Users'],
        summary: 'Simpan preferensi notifikasi personal on-call',
        body: NotificationPrefsSchema,
      },
    },
    async (request) => {
      const userId = request.auth?.user?.id;
      if (!userId) throw new AppError(401, 'UNAUTHORIZED', 'Butuh sesi pengguna');
      const body = NotificationPrefsSchema.parse(request.body);
      const telegramChatIdEnc =
        body.telegramChatId && secretKey ? encryptSecret(body.telegramChatId, secretKey) : null;

      await db
        .insert(userNotificationPrefs)
        .values({
          userId,
          telegramChatIdEnc,
          emailOverride: body.emailOverride ?? null,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: userNotificationPrefs.userId,
          set: {
            telegramChatIdEnc,
            emailOverride: body.emailOverride ?? null,
            updatedAt: new Date(),
          },
        });

      await audit(db, {
        actorUserId: userId,
        action: 'user.notification_prefs_update',
        entityType: 'user',
        entityId: userId,
        ip: request.ip,
      });

      return { ok: true };
    },
  );
}
