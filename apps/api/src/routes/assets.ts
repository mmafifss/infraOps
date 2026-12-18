import type { FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import { and, count, desc, eq, ilike, isNull, or, sql, type Database } from '@infraops/db';
import { assets } from '@infraops/db';
import { PaginationQuerySchema } from '@infraops/shared';
import { audit } from '../lib/audit.js';
import { parseCsv } from '../lib/csv.js';
import { AppError } from '../lib/errors.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const AssetTypeSchema = z.enum([
  'server',
  'vm',
  'router',
  'switch',
  'firewall',
  'nas',
  'workstation',
  'printer',
  'other',
]);

const AssetStatusSchema = z.enum(['active', 'maintenance', 'spare', 'retired']);

const AssetListQuerySchema = PaginationQuerySchema.extend({
  type: AssetTypeSchema.optional(),
  status: AssetStatusSchema.optional(),
  location: z.string().trim().optional(),
  owner_user_id: z.string().uuid().optional(),
});

const CreateAssetSchema = z.object({
  hostname: z.string().trim().min(1).max(200),
  assetTag: z
    .string()
    .trim()
    .regex(/^IOH-\d{6}$/, 'Format assetTag harus IOH-000123')
    .optional(),
  type: AssetTypeSchema.default('server'),
  os: z.string().trim().max(120).nullable().optional(),
  location: z.string().trim().max(120).nullable().optional(),
  ownerUserId: z.string().uuid().nullable().optional(),
  vendor: z.string().trim().max(120).nullable().optional(),
  serialNumber: z.string().trim().max(120).nullable().optional(),
  warrantyExpiry: z.string().datetime().nullable().optional(),
  status: AssetStatusSchema.default('active'),
  notes: z.string().max(4000).nullable().optional(),
});

const UpdateAssetSchema = CreateAssetSchema.partial();
const IdParamSchema = z.object({ id: z.string().uuid() });
const QrQuerySchema = z.object({ format: z.enum(['svg', 'png']).default('svg') });
const ImportQuerySchema = z.object({
  dry_run: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
});

async function generateAssetTag(db: Database): Promise<string> {
  const res = await db.execute(sql`SELECT nextval(pg_get_serial_sequence('assets', 'seq_num')) AS seq`);
  const seq = Number((res.rows[0] as { seq?: string | number } | undefined)?.seq ?? 1);
  return `IOH-${String(seq).padStart(6, '0')}`;
}

export function registerAssetRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
  baseUrl: string,
) {
  app.get(
    '/api/v1/assets',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Assets'],
        summary: 'Daftar aset aktif (non-deleted) dengan filter & pagination',
        querystring: AssetListQuerySchema,
      },
    },
    async (request) => {
      const { page, page_size, q, type, status, location, owner_user_id } =
        AssetListQuerySchema.parse(request.query);
      const offset = (page - 1) * page_size;

      const conditions = [isNull(assets.deletedAt)];
      if (type) conditions.push(eq(assets.type, type));
      if (status) conditions.push(eq(assets.status, status));
      if (location) conditions.push(ilike(assets.location, `%${location}%`));
      if (owner_user_id) conditions.push(eq(assets.ownerUserId, owner_user_id));
      if (q) {
        const searchCond = or(
          ilike(assets.hostname, `%${q}%`),
          ilike(assets.assetTag, `%${q}%`),
          ilike(assets.serialNumber, `%${q}%`),
          ilike(assets.location, `%${q}%`),
        );
        if (searchCond) conditions.push(searchCond);
      }

      const where = and(...conditions);
      const [totalRow] = await db.select({ total: count() }).from(assets).where(where);
      const rows = await db
        .select()
        .from(assets)
        .where(where)
        .orderBy(desc(assets.createdAt))
        .limit(page_size)
        .offset(offset);

      return { data: rows, meta: { page, page_size, total: Number(totalRow?.total ?? 0) } };
    },
  );

  app.get(
    '/api/v1/assets/import/template',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Assets'],
        summary: 'Unduh template CSV import aset',
      },
    },
    async (_request, reply) => {
      const csv = [
        'hostname,type,status,os,location,vendor,serial_number,notes',
        'prod-web-01,server,active,Ubuntu 24.04,Rack-A1,Dell,SN123456,Web server produksi',
      ].join('\n');
      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', 'attachment; filename="assets-template.csv"')
        .send(csv);
    },
  );

  app.post(
    '/api/v1/assets/import',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Assets'],
        summary: 'Import CSV aset (dukung dry_run=true/false)',
        querystring: ImportQuerySchema,
      },
    },
    async (request) => {
      const { dry_run } = request.query as z.infer<typeof ImportQuerySchema>;
      const file = await request.file();
      if (!file) {
        throw new AppError(400, 'VALIDATION_ERROR', 'File CSV wajib diunggah');
      }
      const text = (await file.toBuffer()).toString('utf8');
      const rawRows = parseCsv(text);

      const CsvAssetRow = z.object({
        hostname: z.string().trim().min(1).max(200),
        type: AssetTypeSchema.default('server'),
        status: AssetStatusSchema.default('active'),
        os: z.string().trim().optional(),
        location: z.string().trim().optional(),
        vendor: z.string().trim().optional(),
        serial_number: z.string().trim().optional(),
        notes: z.string().optional(),
      });

      const validRows: Array<{ row: number; data: z.infer<typeof CsvAssetRow> }> = [];
      const invalidRows: Array<{ row: number; errors: string[] }> = [];

      rawRows.forEach((raw, idx) => {
        const parsed = CsvAssetRow.safeParse({
          ...raw,
          type: raw.type || undefined,
          status: raw.status || undefined,
        });
        if (parsed.success) {
          validRows.push({ row: idx + 2, data: parsed.data });
        } else {
          invalidRows.push({
            row: idx + 2,
            errors: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
          });
        }
      });

      let inserted = 0;
      if (!dry_run && validRows.length > 0 && invalidRows.length === 0) {
        for (const item of validRows) {
          const assetTag = await generateAssetTag(db);
          await db.insert(assets).values({
            hostname: item.data.hostname,
            assetTag,
            type: item.data.type,
            status: item.data.status,
            os: item.data.os || null,
            location: item.data.location || null,
            vendor: item.data.vendor || null,
            serialNumber: item.data.serial_number || null,
            notes: item.data.notes || null,
          });
          inserted++;
        }
        await audit(db, {
          actorUserId: request.auth?.user?.id,
          action: 'asset.import_csv',
          entityType: 'asset',
          diff: { inserted },
          ip: request.ip,
        });
      }

      return {
        data: {
          dry_run,
          total_rows: rawRows.length,
          valid_count: validRows.length,
          invalid_count: invalidRows.length,
          invalid_rows: invalidRows,
          inserted,
        },
      };
    },
  );

  app.get(
    '/api/v1/assets/:id',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Assets'],
        summary: 'Detail aset berdasarkan ID',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [asset] = await db
        .select()
        .from(assets)
        .where(and(eq(assets.id, id), isNull(assets.deletedAt)))
        .limit(1);
      if (!asset) {
        throw new AppError(404, 'NOT_FOUND', 'Aset tidak ditemukan');
      }
      return { data: asset };
    },
  );

  app.get(
    '/api/v1/assets/:id/qr',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Assets'],
        summary: 'Generate QR code (SVG/PNG) untuk aset',
        params: IdParamSchema,
        querystring: QrQuerySchema,
      },
    },
    async (request, reply) => {
      const { id } = IdParamSchema.parse(request.params);
      const { format } = QrQuerySchema.parse(request.query);
      const [asset] = await db
        .select({ id: assets.id, assetTag: assets.assetTag })
        .from(assets)
        .where(and(eq(assets.id, id), isNull(assets.deletedAt)))
        .limit(1);
      if (!asset) {
        throw new AppError(404, 'NOT_FOUND', 'Aset tidak ditemukan');
      }

      const payload = `${baseUrl.replace(/\/$/, '')}/assets?id=${asset.id}&tag=${asset.assetTag}`;
      if (format === 'png') {
        const buf = await QRCode.toBuffer(payload, { type: 'png', width: 256, margin: 1 });
        return reply
          .header('Content-Type', 'image/png')
          .header('Content-Disposition', `inline; filename="${asset.assetTag}.png"`)
          .send(buf);
      }

      const svg = await QRCode.toString(payload, { type: 'svg', margin: 1 });
      return reply
        .header('Content-Type', 'image/svg+xml; charset=utf-8')
        .header('Content-Disposition', `inline; filename="${asset.assetTag}.svg"`)
        .send(svg);
    },
  );

  app.post(
    '/api/v1/assets',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Assets'],
        summary: 'Buat aset baru',
        body: CreateAssetSchema,
      },
    },
    async (request, reply) => {
      const body = CreateAssetSchema.parse(request.body);
      const assetTag = body.assetTag ?? (await generateAssetTag(db));

      const [created] = await db
        .insert(assets)
        .values({
          hostname: body.hostname,
          assetTag,
          type: body.type,
          os: body.os ?? null,
          location: body.location ?? null,
          ownerUserId: body.ownerUserId ?? null,
          vendor: body.vendor ?? null,
          serialNumber: body.serialNumber ?? null,
          warrantyExpiry: body.warrantyExpiry ? new Date(body.warrantyExpiry) : null,
          status: body.status,
          notes: body.notes ?? null,
        })
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'asset.create',
        entityType: 'asset',
        entityId: created?.id,
        diff: { hostname: body.hostname, assetTag },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );

  app.patch(
    '/api/v1/assets/:id',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Assets'],
        summary: 'Ubah data aset',
        params: IdParamSchema,
        body: UpdateAssetSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const body = UpdateAssetSchema.parse(request.body);

      const [existing] = await db
        .select()
        .from(assets)
        .where(and(eq(assets.id, id), isNull(assets.deletedAt)))
        .limit(1);
      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'Aset tidak ditemukan');
      }

      const [updated] = await db
        .update(assets)
        .set({
          ...(body.hostname !== undefined ? { hostname: body.hostname } : {}),
          ...(body.type !== undefined ? { type: body.type } : {}),
          ...(body.os !== undefined ? { os: body.os } : {}),
          ...(body.location !== undefined ? { location: body.location } : {}),
          ...(body.ownerUserId !== undefined ? { ownerUserId: body.ownerUserId } : {}),
          ...(body.vendor !== undefined ? { vendor: body.vendor } : {}),
          ...(body.serialNumber !== undefined ? { serialNumber: body.serialNumber } : {}),
          ...(body.warrantyExpiry !== undefined
            ? { warrantyExpiry: body.warrantyExpiry ? new Date(body.warrantyExpiry) : null }
            : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
          updatedAt: new Date(),
        })
        .where(eq(assets.id, id))
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'asset.update',
        entityType: 'asset',
        entityId: id,
        diff: body,
        ip: request.ip,
      });

      return { data: updated };
    },
  );

  app.delete(
    '/api/v1/assets/:id',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Assets'],
        summary: 'Soft-delete aset (admin)',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [existing] = await db
        .select({ id: assets.id })
        .from(assets)
        .where(and(eq(assets.id, id), isNull(assets.deletedAt)))
        .limit(1);
      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'Aset tidak ditemukan');
      }

      await db
        .update(assets)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(eq(assets.id, id));

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'asset.delete',
        entityType: 'asset',
        entityId: id,
        ip: request.ip,
      });

      return { ok: true };
    },
  );
}
