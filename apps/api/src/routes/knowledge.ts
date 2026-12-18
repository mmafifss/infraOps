import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { and, asc, desc, eq, ilike, isNull, or, type Database } from '@infraops/db';
import {
  assets,
  docSpaces,
  documentAssetLinks,
  documentAttachments,
  documentCategoryLinks,
  documentFavorites,
  documents,
  documentTemplates,
  documentVersions,
  glossaryTerms,
} from '@infraops/db';
import { createStoreZip, scanMarkdownSecrets, sha256Hex, slugifyText } from '@infraops/shared';
import { audit } from '../lib/audit.js';
import { AppError } from '../lib/errors.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const IdParamSchema = z.object({ id: z.string().uuid() });

const ALLOWED_ATTACHMENT_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
  'text/plain',
]);
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const UPLOADS_DIR = path.resolve(process.cwd(), 'data/uploads');

const CreateDocSchema = z.object({
  spaceId: z.string().uuid(),
  parentId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(200),
  docType: z
    .enum(['runbook', 'sop', 'topology', 'howto', 'vendor', 'postmortem', 'general'])
    .default('general'),
  status: z.enum(['draft', 'published', 'archived']).default('draft'),
  contentMarkdown: z.string().default(''),
  summary: z.string().max(280).nullable().optional(),
  tags: z.array(z.string()).default([]),
  templateId: z.string().uuid().optional(),
  assetIds: z.array(z.string().uuid()).default([]),
  categories: z.array(z.string()).default([]),
  reviewIntervalDays: z.number().int().min(7).max(730).optional(),
});

const PatchDocSchema = z.object({
  expectedVersion: z.number().int().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  docType: z
    .enum(['runbook', 'sop', 'topology', 'howto', 'vendor', 'postmortem', 'general'])
    .optional(),
  status: z.enum(['draft', 'published', 'archived']).optional(),
  contentMarkdown: z.string().optional(),
  summary: z.string().max(280).nullable().optional(),
  tags: z.array(z.string()).optional(),
  changeNote: z.string().max(300).optional(),
  assetIds: z.array(z.string().uuid()).optional(),
  categories: z.array(z.string()).optional(),
});

const GlossaryBodySchema = z.object({
  term: z.string().trim().min(1).max(120),
  expansion: z.string().max(200).nullable().optional(),
  definitionId: z.string().trim().min(1).max(600),
  termEn: z.string().max(120).nullable().optional(),
  category: z
    .enum([
      'network',
      'security',
      'server',
      'storage_backup',
      'monitoring',
      'incident_mgmt',
      'database',
      'cloud_virtualization',
      'general',
    ])
    .default('general'),
  aliases: z.array(z.string()).default([]),
  example: z.string().max(400).nullable().optional(),
  seeAlso: z.array(z.string().uuid()).default([]),
  autoLink: z.boolean().default(true),
});

function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'file';
}

async function assertNoSecrets(
  db: Database,
  markdown: string,
  userRole: string | undefined,
  actorUserId: string | undefined,
  ip: string,
  entityId?: string,
) {
  const scan = scanMarkdownSecrets(markdown);
  if (scan.lines.length > 0) {
    throw new AppError(
      422,
      'SECRET_DETECTED',
      `Terdeteksi potensi kredensial/secret pada baris: ${scan.lines.join(', ')}`,
      scan.lines.map((line) => ({ line })),
    );
  }
  if (scan.hasAllowMarker && userRole === 'admin') {
    await audit(db, {
      actorUserId,
      action: 'document.secret_override',
      entityType: 'document',
      entityId,
      ip,
    });
  }
}

export function registerKnowledgeRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
) {
  app.get(
    '/api/v1/doc-spaces',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Knowledge Base'], summary: 'Daftar ruang dokumentasi' },
    },
    async () => {
      const rows = await db.select().from(docSpaces).orderBy(asc(docSpaces.sortOrder));
      return { data: rows };
    },
  );

  app.get(
    '/api/v1/document-templates',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Knowledge Base'], summary: 'Daftar template dokumen bawaan' },
    },
    async () => {
      const rows = await db.select().from(documentTemplates).orderBy(asc(documentTemplates.name));
      return { data: rows };
    },
  );

  app.get(
    '/api/v1/doc-spaces/:id/export',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Knowledge Base'], summary: 'Ekspor seluruh dokumen dalam space sebagai ZIP', params: IdParamSchema },
    },
    async (request, reply) => {
      const { id } = IdParamSchema.parse(request.params);
      const [space] = await db.select().from(docSpaces).where(eq(docSpaces.id, id)).limit(1);
      if (!space) throw new AppError(404, 'NOT_FOUND', 'Space tidak ditemukan');

      const docs = await db
        .select()
        .from(documents)
        .where(and(eq(documents.spaceId, id), isNull(documents.deletedAt)));

      const entries = docs.map((d) => ({
        name: `${sanitizeFilename(d.slug)}.md`,
        data: Buffer.from(`# ${d.title}\n\n${d.contentMarkdown}`, 'utf8'),
      }));
      const zipBuf = createStoreZip(entries);
      reply.header('Content-Type', 'application/zip');
      reply.header('Content-Disposition', `attachment; filename="${sanitizeFilename(space.slug)}.zip"`);
      return reply.send(zipBuf);
    },
  );

  app.get(
    '/api/v1/documents',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Knowledge Base'], summary: 'Daftar dokumen dengan filter dan pencarian' },
    },
    async (request) => {
      const q = request.query as {
        space?: string;
        type?: string;
        status?: string;
        tag?: string;
        stale?: string;
        q?: string;
      };
      const conds = [isNull(documents.deletedAt)];
      if (q.space) conds.push(eq(documents.spaceId, q.space));
      if (q.type) conds.push(eq(documents.docType, q.type as typeof documents.$inferSelect.docType));
      if (q.status) conds.push(eq(documents.status, q.status as typeof documents.$inferSelect.status));
      if (q.q) {
        conds.push(
          or(ilike(documents.title, `%${q.q}%`), ilike(documents.contentMarkdown, `%${q.q}%`))!,
        );
      }

      let rows = await db
        .select()
        .from(documents)
        .where(and(...conds))
        .orderBy(desc(documents.updatedAt));

      if (q.tag) {
        rows = rows.filter((r) => r.tags.includes(q.tag!));
      }
      const now = Date.now();
      const enriched = rows.map((r) => ({
        ...r,
        isStale:
          r.status === 'published' && r.nextReviewAt !== null && r.nextReviewAt.getTime() < now,
      }));
      return { data: q.stale === 'true' ? enriched.filter((r) => r.isStale) : enriched };
    },
  );

  app.post(
    '/api/v1/documents',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: { tags: ['Knowledge Base'], summary: 'Buat dokumen baru', body: CreateDocSchema },
    },
    async (request, reply) => {
      const body = CreateDocSchema.parse(request.body);
      let content = body.contentMarkdown;
      if (body.templateId && !content.trim()) {
        const [tpl] = await db
          .select()
          .from(documentTemplates)
          .where(eq(documentTemplates.id, body.templateId))
          .limit(1);
        if (tpl) content = tpl.contentMarkdown;
      }

      await assertNoSecrets(
        db,
        content,
        request.auth?.user?.role,
        request.auth?.user?.id,
        request.ip,
      );

      const now = new Date();
      const intervalDays =
        body.reviewIntervalDays ??
        (body.docType === 'runbook' || body.docType === 'topology' ? 90 : 180);
      const slug = `${slugifyText(body.title)}-${crypto.randomBytes(2).toString('hex')}`;

      const [created] = await db
        .insert(documents)
        .values({
          spaceId: body.spaceId,
          parentId: body.parentId ?? null,
          title: body.title,
          slug,
          docType: body.docType,
          status: body.status,
          contentMarkdown: content,
          summary: body.summary ?? null,
          tags: body.tags,
          ownerUserId: request.auth?.user?.id ?? null,
          reviewIntervalDays: intervalDays,
          lastReviewedAt: now,
          nextReviewAt: new Date(now.getTime() + intervalDays * 86_400_000),
          currentVersion: 1,
        })
        .returning();

      if (created) {
        await db.insert(documentVersions).values({
          documentId: created.id,
          version: 1,
          title: created.title,
          contentMarkdown: created.contentMarkdown,
          editedBy: request.auth?.user?.id ?? null,
          changeNote: 'Versi awal',
        });
        if (body.assetIds.length > 0) {
          await db
            .insert(documentAssetLinks)
            .values(body.assetIds.map((assetId) => ({ documentId: created.id, assetId })))
            .onConflictDoNothing();
        }
        if (body.categories.length > 0) {
          await db
            .insert(documentCategoryLinks)
            .values(body.categories.map((category) => ({ documentId: created.id, category })))
            .onConflictDoNothing();
        }
      }

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'document.create',
        entityType: 'document',
        entityId: created?.id,
        diff: { title: body.title, docType: body.docType },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );

  app.get(
    '/api/v1/documents/:id',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Knowledge Base'], summary: 'Detail dokumen beserta backlinks dan lampiran', params: IdParamSchema },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [doc] = await db
        .select()
        .from(documents)
        .where(and(eq(documents.id, id), isNull(documents.deletedAt)))
        .limit(1);
      if (!doc) throw new AppError(404, 'NOT_FOUND', 'Dokumen tidak ditemukan');

      const versions = await db
        .select()
        .from(documentVersions)
        .where(eq(documentVersions.documentId, id))
        .orderBy(desc(documentVersions.version));

      const attachments = await db
        .select()
        .from(documentAttachments)
        .where(eq(documentAttachments.documentId, id));

      const linkedAssets = await db
        .select({ id: assets.id, hostname: assets.hostname, status: assets.status })
        .from(documentAssetLinks)
        .innerJoin(assets, eq(documentAssetLinks.assetId, assets.id))
        .where(eq(documentAssetLinks.documentId, id));

      const allDocs = await db
        .select({ id: documents.id, title: documents.title, slug: documents.slug, contentMarkdown: documents.contentMarkdown })
        .from(documents)
        .where(isNull(documents.deletedAt));
      const backlinks = allDocs
        .filter((d) => d.id !== doc.id && d.contentMarkdown.includes(`[[doc:${doc.slug}]]`))
        .map(({ id: bid, title, slug }) => ({ id: bid, title, slug }));

      return {
        data: {
          ...doc,
          isStale:
            doc.status === 'published' &&
            doc.nextReviewAt !== null &&
            doc.nextReviewAt.getTime() < Date.now(),
          versions,
          attachments,
          linkedAssets,
          backlinks,
        },
      };
    },
  );

  app.patch(
    '/api/v1/documents/:id',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Knowledge Base'],
        summary: 'Perbarui dokumen (optimistic lock + secret scanner + versi)',
        params: IdParamSchema,
        body: PatchDocSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const body = PatchDocSchema.parse(request.body);
      const [existing] = await db
        .select()
        .from(documents)
        .where(and(eq(documents.id, id), isNull(documents.deletedAt)))
        .limit(1);
      if (!existing) throw new AppError(404, 'NOT_FOUND', 'Dokumen tidak ditemukan');

      if (existing.currentVersion !== body.expectedVersion) {
        throw new AppError(409, 'CONFLICT', 'Dokumen telah diubah pengguna lain. Muat ulang versi terbaru.');
      }

      const nextContent = body.contentMarkdown ?? existing.contentMarkdown;
      const nextTitle = body.title ?? existing.title;
      await assertNoSecrets(
        db,
        nextContent,
        request.auth?.user?.role,
        request.auth?.user?.id,
        request.ip,
        id,
      );

      const contentChanged =
        nextTitle !== existing.title || nextContent !== existing.contentMarkdown;
      const nextVersion = contentChanged ? existing.currentVersion + 1 : existing.currentVersion;

      const [updated] = await db
        .update(documents)
        .set({
          title: nextTitle,
          docType: body.docType ?? existing.docType,
          status: body.status ?? existing.status,
          contentMarkdown: nextContent,
          summary: body.summary !== undefined ? body.summary : existing.summary,
          tags: body.tags ?? existing.tags,
          currentVersion: nextVersion,
          updatedAt: new Date(),
        })
        .where(eq(documents.id, id))
        .returning();

      if (contentChanged) {
        await db.insert(documentVersions).values({
          documentId: id,
          version: nextVersion,
          title: nextTitle,
          contentMarkdown: nextContent,
          editedBy: request.auth?.user?.id ?? null,
          changeNote: body.changeNote ?? null,
        });
      }

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'document.update',
        entityType: 'document',
        entityId: id,
        diff: { version: nextVersion, status: body.status },
        ip: request.ip,
      });

      return { data: updated };
    },
  );

  app.delete(
    '/api/v1/documents/:id',
    {
      preHandler: [auth.requireRole('admin')],
      schema: { tags: ['Knowledge Base'], summary: 'Soft-delete dokumen', params: IdParamSchema },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, id));
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'document.delete',
        entityType: 'document',
        entityId: id,
        ip: request.ip,
      });
      return { ok: true };
    },
  );

  app.post(
    '/api/v1/documents/:id/reviewed',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: { tags: ['Knowledge Base'], summary: 'Tandai dokumen sudah direview', params: IdParamSchema },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [doc] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
      if (!doc) throw new AppError(404, 'NOT_FOUND', 'Dokumen tidak ditemukan');

      const now = new Date();
      const days = doc.reviewIntervalDays ?? 180;
      const [updated] = await db
        .update(documents)
        .set({
          lastReviewedAt: now,
          nextReviewAt: new Date(now.getTime() + days * 86_400_000),
          updatedAt: now,
        })
        .where(eq(documents.id, id))
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'document.reviewed',
        entityType: 'document',
        entityId: id,
        ip: request.ip,
      });
      return { data: updated };
    },
  );

  app.get(
    '/api/v1/documents/:id/diff',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Knowledge Base'], summary: 'Diff dua versi dokumen', params: IdParamSchema },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const { from, to } = request.query as { from?: string; to?: string };
      const vFrom = Number(from ?? 1);
      const vTo = Number(to ?? 2);
      const rows = await db
        .select()
        .from(documentVersions)
        .where(eq(documentVersions.documentId, id));
      const a = rows.find((r) => r.version === vFrom);
      const b = rows.find((r) => r.version === vTo);
      if (!a || !b) throw new AppError(404, 'NOT_FOUND', 'Versi tidak ditemukan');
      return { data: { from: a, to: b } };
    },
  );

  app.post(
    '/api/v1/documents/:id/restore/:version',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: { tags: ['Knowledge Base'], summary: 'Pulihkan versi dokumen (membuat versi baru)' },
    },
    async (request) => {
      const { id, version } = request.params as { id: string; version: string };
      const [doc] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
      if (!doc) throw new AppError(404, 'NOT_FOUND', 'Dokumen tidak ditemukan');
      const [ver] = await db
        .select()
        .from(documentVersions)
        .where(and(eq(documentVersions.documentId, id), eq(documentVersions.version, Number(version))))
        .limit(1);
      if (!ver) throw new AppError(404, 'NOT_FOUND', 'Versi tidak ditemukan');

      const nextVer = doc.currentVersion + 1;
      const [updated] = await db
        .update(documents)
        .set({
          title: ver.title,
          contentMarkdown: ver.contentMarkdown,
          currentVersion: nextVer,
          updatedAt: new Date(),
        })
        .where(eq(documents.id, id))
        .returning();

      await db.insert(documentVersions).values({
        documentId: id,
        version: nextVer,
        title: ver.title,
        contentMarkdown: ver.contentMarkdown,
        editedBy: request.auth?.user?.id ?? null,
        changeNote: `Pulihkan dari versi ${version}`,
      });

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'document.restore',
        entityType: 'document',
        entityId: id,
        diff: { restoredFrom: Number(version), newVersion: nextVer },
        ip: request.ip,
      });
      return { data: updated };
    },
  );

  app.post(
    '/api/v1/documents/:id/attachments',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: { tags: ['Knowledge Base'], summary: 'Unggah lampiran dokumen (maks 10 MB)', params: IdParamSchema },
    },
    async (request, reply) => {
      const { id } = IdParamSchema.parse(request.params);
      const file = await request.file({ limits: { fileSize: MAX_ATTACHMENT_BYTES } });
      if (!file) throw new AppError(400, 'VALIDATION_ERROR', 'File tidak ditemukan');
      if (!ALLOWED_ATTACHMENT_MIME.has(file.mimetype)) {
        throw new AppError(400, 'VALIDATION_ERROR', `Tipe file tidak diizinkan: ${file.mimetype}`);
      }
      const buf = await file.toBuffer();
      if (buf.length > MAX_ATTACHMENT_BYTES) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Ukuran file melebihi 10 MB');
      }

      await fs.mkdir(UPLOADS_DIR, { recursive: true });
      const safeName = sanitizeFilename(file.filename);
      const storedName = `${id}-${Date.now()}-${safeName}`;
      const storagePath = path.join(UPLOADS_DIR, storedName);
      await fs.writeFile(storagePath, buf);

      const [created] = await db
        .insert(documentAttachments)
        .values({
          documentId: id,
          filename: safeName,
          mime: file.mimetype,
          sizeBytes: buf.length,
          sha256: sha256Hex(buf.toString('base64')),
          storagePath: storedName,
          uploadedBy: request.auth?.user?.id ?? null,
        })
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'document_attachment.upload',
        entityType: 'document',
        entityId: id,
        diff: { filename: safeName, sizeBytes: buf.length },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );

  app.get(
    '/api/v1/attachments/:attId',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Knowledge Base'], summary: 'Unduh lampiran dokumen' },
    },
    async (request, reply) => {
      const { attId } = request.params as { attId: string };
      const [att] = await db
        .select()
        .from(documentAttachments)
        .where(eq(documentAttachments.id, attId))
        .limit(1);
      if (!att) throw new AppError(404, 'NOT_FOUND', 'Lampiran tidak ditemukan');
      const fullPath = path.join(UPLOADS_DIR, path.basename(att.storagePath));
      const buf = await fs.readFile(fullPath).catch(() => null);
      if (!buf) throw new AppError(404, 'NOT_FOUND', 'File lampiran tidak ditemukan di disk');
      reply.header('Content-Type', att.mime);
      reply.header('Content-Disposition', `attachment; filename="${sanitizeFilename(att.filename)}"`);
      return reply.send(buf);
    },
  );

  app.delete(
    '/api/v1/documents/:id/attachments/:attId',
    {
      preHandler: [auth.requireRole('admin')],
      schema: { tags: ['Knowledge Base'], summary: 'Hapus lampiran dokumen (admin)' },
    },
    async (request) => {
      const { id, attId } = request.params as { id: string; attId: string };
      const [att] = await db
        .select()
        .from(documentAttachments)
        .where(and(eq(documentAttachments.id, attId), eq(documentAttachments.documentId, id)))
        .limit(1);
      if (!att) throw new AppError(404, 'NOT_FOUND', 'Lampiran tidak ditemukan');
      await fs.unlink(path.join(UPLOADS_DIR, path.basename(att.storagePath))).catch(() => undefined);
      await db.delete(documentAttachments).where(eq(documentAttachments.id, attId));
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'document_attachment.delete',
        entityType: 'document',
        entityId: id,
        diff: { attId, filename: att.filename },
        ip: request.ip,
      });
      return { ok: true };
    },
  );

  app.post(
    '/api/v1/documents/:id/favorite',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Knowledge Base'], summary: 'Toggle favorit dokumen', params: IdParamSchema },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const userId = request.auth?.user?.id;
      if (!userId) throw new AppError(401, 'UNAUTHORIZED', 'Butuh sesi pengguna');
      const [existing] = await db
        .select()
        .from(documentFavorites)
        .where(and(eq(documentFavorites.userId, userId), eq(documentFavorites.documentId, id)))
        .limit(1);
      if (existing) {
        await db
          .delete(documentFavorites)
          .where(and(eq(documentFavorites.userId, userId), eq(documentFavorites.documentId, id)));
        return { favorited: false };
      }
      await db.insert(documentFavorites).values({ userId, documentId: id });
      return { favorited: true };
    },
  );

  app.get(
    '/api/v1/documents/:id/export',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Knowledge Base'], summary: 'Ekspor dokumen ke .md atau .pdf', params: IdParamSchema },
    },
    async (request, reply) => {
      const { id } = IdParamSchema.parse(request.params);
      const format = (request.query as { format?: string }).format === 'pdf' ? 'pdf' : 'md';
      const [doc] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
      if (!doc) throw new AppError(404, 'NOT_FOUND', 'Dokumen tidak ditemukan');

      const fname = sanitizeFilename(doc.slug);
      if (format === 'md') {
        reply.header('Content-Type', 'text/markdown; charset=utf-8');
        reply.header('Content-Disposition', `attachment; filename="${fname}.md"`);
        return reply.send(`# ${doc.title}\n\n${doc.contentMarkdown}\n`);
      }

      const pdf = new PDFDocument({ margin: 48 });
      const chunks: Buffer[] = [];
      pdf.on('data', (c: Buffer) => chunks.push(c));
      const done = new Promise<Buffer>((resolve) => pdf.on('end', () => resolve(Buffer.concat(chunks))));
      pdf.fontSize(18).text(doc.title);
      pdf.moveDown(0.5);
      pdf.fontSize(10).fillColor('#666666').text(`Tipe: ${doc.docType} | Versi: v${doc.currentVersion}`);
      pdf.moveDown();
      pdf.fontSize(11).fillColor('#111111').text(doc.contentMarkdown);
      pdf.end();
      const buf = await done;
      reply.header('Content-Type', 'application/pdf');
      reply.header('Content-Disposition', `attachment; filename="${fname}.pdf"`);
      return reply.send(buf);
    },
  );

  // Glossary API
  app.get(
    '/api/v1/glossary',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Glossary'], summary: 'Daftar istilah kamus teknis (ETag cached)' },
    },
    async (request, reply) => {
      const { q, category, letter } = request.query as {
        q?: string;
        category?: string;
        letter?: string;
      };
      const conds = [];
      if (category) {
        conds.push(eq(glossaryTerms.category, category as typeof glossaryTerms.$inferSelect.category));
      }
      if (q) {
        conds.push(
          or(
            ilike(glossaryTerms.term, `%${q}%`),
            ilike(glossaryTerms.expansion, `%${q}%`),
            ilike(glossaryTerms.definitionId, `%${q}%`),
          )!,
        );
      }
      let rows = await db
        .select()
        .from(glossaryTerms)
        .where(conds.length > 0 ? and(...conds) : undefined)
        .orderBy(asc(glossaryTerms.term));

      if (letter) {
        const up = letter.toUpperCase();
        rows = rows.filter((r) => r.term.toUpperCase().startsWith(up));
      }

      const etag = `"${sha256Hex(JSON.stringify(rows.map((r) => [r.id, r.updatedAt])))}"`;
      if (request.headers['if-none-match'] === etag) {
        return reply.status(304).send();
      }
      reply.header('ETag', etag);
      return { data: rows };
    },
  );

  app.post(
    '/api/v1/glossary',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: { tags: ['Glossary'], summary: 'Tambah istilah kamus teknis', body: GlossaryBodySchema },
    },
    async (request, reply) => {
      const body = GlossaryBodySchema.parse(request.body);
      const [created] = await db
        .insert(glossaryTerms)
        .values({
          ...body,
          createdBy: request.auth?.user?.id ?? null,
        })
        .returning();
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'glossary.create',
        entityType: 'glossary_term',
        entityId: created?.id,
        diff: { term: body.term },
        ip: request.ip,
      });
      return reply.status(201).send({ data: created });
    },
  );

  app.patch(
    '/api/v1/glossary/:id',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Glossary'],
        summary: 'Perbarui istilah kamus teknis',
        params: IdParamSchema,
        body: GlossaryBodySchema.partial(),
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const body = GlossaryBodySchema.partial().parse(request.body);
      const [updated] = await db
        .update(glossaryTerms)
        .set({ ...body, updatedAt: new Date() })
        .where(eq(glossaryTerms.id, id))
        .returning();
      if (!updated) throw new AppError(404, 'NOT_FOUND', 'Istilah tidak ditemukan');
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'glossary.update',
        entityType: 'glossary_term',
        entityId: id,
        diff: { term: updated.term },
        ip: request.ip,
      });
      return { data: updated };
    },
  );

  app.post(
    '/api/v1/glossary/import',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Glossary'],
        summary: 'Import kamus JSON (mendukung ?dry_run=true)',
        body: z.object({ items: z.array(GlossaryBodySchema).min(1) }),
      },
    },
    async (request) => {
      const dryRun = (request.query as { dry_run?: string }).dry_run === 'true';
      const { items } = request.body as { items: Array<z.infer<typeof GlossaryBodySchema>> };
      if (dryRun) {
        return { data: { validCount: items.length, invalidCount: 0 } };
      }
      let imported = 0;
      for (const item of items) {
        await db
          .insert(glossaryTerms)
          .values({ ...item, createdBy: request.auth?.user?.id ?? null })
          .onConflictDoUpdate({
            target: glossaryTerms.term,
            set: {
              expansion: item.expansion ?? null,
              definitionId: item.definitionId,
              termEn: item.termEn ?? null,
              category: item.category,
              aliases: item.aliases,
              example: item.example ?? null,
              updatedAt: new Date(),
            },
          });
        imported++;
      }
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'glossary.import',
        entityType: 'glossary_term',
        diff: { imported },
        ip: request.ip,
      });
      return { data: { imported } };
    },
  );

  app.delete(
    '/api/v1/glossary/:id',
    {
      preHandler: [auth.requireRole('admin')],
      schema: { tags: ['Glossary'], summary: 'Hapus istilah kamus', params: IdParamSchema },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      await db.delete(glossaryTerms).where(eq(glossaryTerms.id, id));
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'glossary.delete',
        entityType: 'glossary_term',
        entityId: id,
        ip: request.ip,
      });
      return { ok: true };
    },
  );

  app.get(
    '/api/v1/glossary/export',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Glossary'], summary: 'Ekspor kamus teknis (JSON/CSV)' },
    },
    async (request, reply) => {
      const format = (request.query as { format?: string }).format === 'csv' ? 'csv' : 'json';
      const rows = await db.select().from(glossaryTerms).orderBy(asc(glossaryTerms.term));
      if (format === 'json') {
        reply.header('Content-Type', 'application/json');
        reply.header('Content-Disposition', 'attachment; filename="glossary.json"');
        return reply.send(rows);
      }
      const header = 'term,expansion,category,definition_id\n';
      const body = rows
        .map((r) =>
          [r.term, r.expansion ?? '', r.category, r.definitionId]
            .map((v) => `"${String(v).replace(/"/g, '""')}"`)
            .join(','),
        )
        .join('\n');
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', 'attachment; filename="glossary.csv"');
      return reply.send(header + body + '\n');
    },
  );
}
