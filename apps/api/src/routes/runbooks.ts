import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, asc, count, desc, eq, isNull, sql, type Database } from '@infraops/db';
import { contacts, runbooks, runbookVersions } from '@infraops/db';
import { PaginationQuerySchema } from '@infraops/shared';
import { audit } from '../lib/audit.js';
import { AppError } from '../lib/errors.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const ListRunbooksQuerySchema = PaginationQuerySchema.extend({
  asset_id: z.string().uuid().optional(),
  category: z.string().trim().optional(),
});

const CreateRunbookSchema = z.object({
  assetId: z.string().uuid().nullable().optional(),
  category: z.string().trim().min(1).max(80).default('general'),
  title: z.string().trim().min(1).max(200),
  contentMarkdown: z.string().min(1),
  tags: z.array(z.string().trim().min(1)).default([]),
});

const UpdateRunbookSchema = CreateRunbookSchema.partial();

const CreateContactSchema = z.object({
  name: z.string().trim().min(1).max(120),
  role: z.string().trim().max(120).nullable().optional(),
  vendor: z.string().trim().max(120).nullable().optional(),
  phone: z.string().trim().max(60).nullable().optional(),
  email: z.string().trim().email().nullable().optional(),
  escalationLevel: z.number().int().min(1).max(5).default(1),
  notes: z.string().max(1000).nullable().optional(),
});

const IdParamSchema = z.object({ id: z.string().uuid() });

export function registerRunbookRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
) {
  app.get(
    '/api/v1/runbooks',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Runbooks'],
        summary: 'Daftar runbook (mendukung full-text search q)',
        querystring: ListRunbooksQuerySchema,
      },
    },
    async (request) => {
      const { page, page_size, q, asset_id, category } = ListRunbooksQuerySchema.parse(
        request.query,
      );
      const offset = (page - 1) * page_size;
      const conds = [isNull(runbooks.deletedAt)];
      if (asset_id) conds.push(eq(runbooks.assetId, asset_id));
      if (category) conds.push(eq(runbooks.category, category));
      if (q) {
        conds.push(
          sql`to_tsvector('simple', coalesce(${runbooks.title}, '') || ' ' || coalesce(${runbooks.contentMarkdown}, '')) @@ plainto_tsquery('simple', ${q})`,
        );
      }

      const where = and(...conds);
      const [totalRow] = await db.select({ total: count() }).from(runbooks).where(where);
      const rows = await db
        .select()
        .from(runbooks)
        .where(where)
        .orderBy(desc(runbooks.updatedAt))
        .limit(page_size)
        .offset(offset);

      return { data: rows, meta: { page, page_size, total: Number(totalRow?.total ?? 0) } };
    },
  );

  app.get(
    '/api/v1/runbooks/:id',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Runbooks'],
        summary: 'Detail runbook beserta riwayat versi',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [rb] = await db
        .select()
        .from(runbooks)
        .where(and(eq(runbooks.id, id), isNull(runbooks.deletedAt)))
        .limit(1);
      if (!rb) {
        throw new AppError(404, 'NOT_FOUND', 'Runbook tidak ditemukan');
      }

      const versions = await db
        .select()
        .from(runbookVersions)
        .where(eq(runbookVersions.runbookId, id))
        .orderBy(desc(runbookVersions.at))
        .limit(20);

      return { data: { ...rb, versions } };
    },
  );

  app.post(
    '/api/v1/runbooks',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Runbooks'],
        summary: 'Buat runbook baru',
        body: CreateRunbookSchema,
      },
    },
    async (request, reply) => {
      const body = CreateRunbookSchema.parse(request.body);
      const [created] = await db
        .insert(runbooks)
        .values({
          assetId: body.assetId ?? null,
          category: body.category,
          title: body.title,
          contentMarkdown: body.contentMarkdown,
          tags: body.tags,
          updatedBy: request.auth?.user?.id ?? null,
        })
        .returning();

      if (created) {
        await db.insert(runbookVersions).values({
          runbookId: created.id,
          contentMarkdown: body.contentMarkdown,
          editedBy: request.auth?.user?.id ?? null,
        });
      }

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'runbook.create',
        entityType: 'runbook',
        entityId: created?.id,
        diff: { title: body.title, category: body.category },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );

  app.patch(
    '/api/v1/runbooks/:id',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Runbooks'],
        summary: 'Ubah runbook dan simpan snapshot versi baru',
        params: IdParamSchema,
        body: UpdateRunbookSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const body = UpdateRunbookSchema.parse(request.body);

      const [existing] = await db
        .select()
        .from(runbooks)
        .where(and(eq(runbooks.id, id), isNull(runbooks.deletedAt)))
        .limit(1);
      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'Runbook tidak ditemukan');
      }

      const now = new Date();
      const [updated] = await db
        .update(runbooks)
        .set({
          ...body,
          updatedBy: request.auth?.user?.id ?? null,
          updatedAt: now,
        })
        .where(eq(runbooks.id, id))
        .returning();

      if (body.contentMarkdown && body.contentMarkdown !== existing.contentMarkdown) {
        await db.insert(runbookVersions).values({
          runbookId: id,
          contentMarkdown: body.contentMarkdown,
          editedBy: request.auth?.user?.id ?? null,
          at: now,
        });
      }

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'runbook.update',
        entityType: 'runbook',
        entityId: id,
        diff: { title: body.title, category: body.category },
        ip: request.ip,
      });

      return { data: updated };
    },
  );

  app.delete(
    '/api/v1/runbooks/:id',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Runbooks'],
        summary: 'Soft-delete runbook (admin)',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      await db
        .update(runbooks)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(eq(runbooks.id, id));

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'runbook.delete',
        entityType: 'runbook',
        entityId: id,
        ip: request.ip,
      });
      return { ok: true };
    },
  );

  app.get(
    '/api/v1/contacts',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Contacts'],
        summary: 'Daftar kontak eskalasi & vendor',
      },
    },
    async () => {
      const rows = await db.select().from(contacts).orderBy(asc(contacts.escalationLevel));
      return { data: rows };
    },
  );

  app.post(
    '/api/v1/contacts',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Contacts'],
        summary: 'Tambah kontak eskalasi',
        body: CreateContactSchema,
      },
    },
    async (request, reply) => {
      const body = CreateContactSchema.parse(request.body);
      const [created] = await db
        .insert(contacts)
        .values({
          name: body.name,
          role: body.role ?? null,
          vendor: body.vendor ?? null,
          phone: body.phone ?? null,
          email: body.email ?? null,
          escalationLevel: body.escalationLevel,
          notes: body.notes ?? null,
        })
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'contact.create',
        entityType: 'contact',
        entityId: created?.id,
        diff: { name: body.name, escalationLevel: body.escalationLevel },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );

  app.delete(
    '/api/v1/contacts/:id',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Contacts'],
        summary: 'Hapus kontak eskalasi',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      await db.delete(contacts).where(eq(contacts.id, id));
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'contact.delete',
        entityType: 'contact',
        entityId: id,
        ip: request.ip,
      });
      return { ok: true };
    },
  );
}
