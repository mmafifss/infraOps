import net from 'node:net';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, count, desc, eq, ilike, isNull, type Database } from '@infraops/db';
import { assets, ipAddresses, subnets } from '@infraops/db';
import {
  getCidrHostCapacity,
  isIpInCidr,
  isValidCidr,
  listCidrHosts,
  PaginationQuerySchema,
} from '@infraops/shared';
import { audit } from '../lib/audit.js';
import { parseCsv } from '../lib/csv.js';
import { AppError } from '../lib/errors.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const CreateSubnetSchema = z.object({
  name: z.string().trim().min(1).max(120),
  cidr: z.string().trim().refine(isValidCidr, 'CIDR IPv4 tidak valid (contoh: 10.10.1.0/24)'),
  vlanId: z.number().int().min(1).max(4094).nullable().optional(),
  site: z.string().trim().min(1).max(120).default('default'),
  gateway: z
    .string()
    .trim()
    .refine((v) => net.isIPv4(v), 'Gateway harus IPv4 valid')
    .nullable()
    .optional(),
  notes: z.string().max(2000).nullable().optional(),
});

const IpStatusSchema = z.enum(['used', 'reserved', 'available']);

const CreateIpSchema = z.object({
  subnetId: z.string().uuid(),
  assetId: z.string().uuid().nullable().optional(),
  ipAddress: z.string().trim().refine((v) => net.isIPv4(v), 'IP address harus IPv4 valid'),
  status: IpStatusSchema.default('used'),
  notes: z.string().max(2000).nullable().optional(),
});

const UpdateIpSchema = z.object({
  assetId: z.string().uuid().nullable().optional(),
  status: IpStatusSchema.optional(),
  notes: z.string().max(2000).nullable().optional(),
});

const IpListQuerySchema = PaginationQuerySchema.extend({
  subnet_id: z.string().uuid().optional(),
  asset_id: z.string().uuid().optional(),
  status: IpStatusSchema.optional(),
});

const IdParamSchema = z.object({ id: z.string().uuid() });
const ImportQuerySchema = z.object({
  dry_run: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
});

function isPgUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '23505'
  );
}

export function registerIpamRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
) {
  app.get(
    '/api/v1/subnets',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['IPAM'],
        summary: 'Daftar subnet beserta utilisasi (% terpakai)',
      },
    },
    async () => {
      const subnetRows = await db.select().from(subnets).orderBy(desc(subnets.createdAt));
      const ipCounts = await db
        .select({
          subnetId: ipAddresses.subnetId,
          usedCount: count(),
        })
        .from(ipAddresses)
        .groupBy(ipAddresses.subnetId);

      const countMap = new Map(ipCounts.map((r) => [r.subnetId, Number(r.usedCount)]));

      const data = subnetRows.map((s) => {
        const capacity = getCidrHostCapacity(s.cidr);
        const assigned = countMap.get(s.id) ?? 0;
        const utilizationPct = capacity > 0 ? Math.round((assigned / capacity) * 1000) / 10 : 0;
        return {
          ...s,
          capacity,
          assignedCount: assigned,
          utilizationPct,
        };
      });

      return { data };
    },
  );

  app.get(
    '/api/v1/subnets/:id',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['IPAM'],
        summary: 'Detail subnet beserta peta IP',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [subnet] = await db.select().from(subnets).where(eq(subnets.id, id)).limit(1);
      if (!subnet) {
        throw new AppError(404, 'NOT_FOUND', 'Subnet tidak ditemukan');
      }

      const assigned = await db
        .select({
          id: ipAddresses.id,
          ipAddress: ipAddresses.ipAddress,
          status: ipAddresses.status,
          assetId: ipAddresses.assetId,
          notes: ipAddresses.notes,
        })
        .from(ipAddresses)
        .where(eq(ipAddresses.subnetId, id));

      const assignedMap = new Map(assigned.map((a) => [a.ipAddress, a]));
      const hosts = listCidrHosts(subnet.cidr, 512);
      const ipMap = hosts.map((ip) => {
        const match = assignedMap.get(ip);
        return {
          ipAddress: ip,
          status: match?.status ?? 'available',
          id: match?.id ?? null,
          assetId: match?.assetId ?? null,
          notes: match?.notes ?? null,
        };
      });

      return {
        data: {
          ...subnet,
          capacity: getCidrHostCapacity(subnet.cidr),
          assignedCount: assigned.length,
          ipMap,
        },
      };
    },
  );

  app.post(
    '/api/v1/subnets',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['IPAM'],
        summary: 'Buat subnet baru',
        body: CreateSubnetSchema,
      },
    },
    async (request, reply) => {
      const body = CreateSubnetSchema.parse(request.body);
      if (body.gateway && !isIpInCidr(body.gateway, body.cidr)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Gateway harus berada di dalam CIDR subnet');
      }

      try {
        const [created] = await db
          .insert(subnets)
          .values({
            name: body.name,
            cidr: body.cidr,
            vlanId: body.vlanId ?? null,
            site: body.site,
            gateway: body.gateway ?? null,
            notes: body.notes ?? null,
          })
          .returning();

        await audit(db, {
          actorUserId: request.auth?.user?.id,
          action: 'subnet.create',
          entityType: 'subnet',
          entityId: created?.id,
          diff: { name: body.name, cidr: body.cidr, site: body.site },
          ip: request.ip,
        });

        return reply.status(201).send({ data: created });
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(409, 'CONFLICT', 'Kombinasi CIDR dan site sudah ada');
        }
        throw err;
      }
    },
  );

  app.delete(
    '/api/v1/subnets/:id',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['IPAM'],
        summary: 'Hapus subnet (admin)',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [existing] = await db
        .select({ id: subnets.id })
        .from(subnets)
        .where(eq(subnets.id, id))
        .limit(1);
      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'Subnet tidak ditemukan');
      }

      await db.delete(subnets).where(eq(subnets.id, id));
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'subnet.delete',
        entityType: 'subnet',
        entityId: id,
        ip: request.ip,
      });
      return { ok: true };
    },
  );

  app.get(
    '/api/v1/ip-addresses',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['IPAM'],
        summary: 'Daftar alamat IP',
        querystring: IpListQuerySchema,
      },
    },
    async (request) => {
      const { page, page_size, subnet_id, asset_id, status, q } = IpListQuerySchema.parse(
        request.query,
      );
      const offset = (page - 1) * page_size;
      const conditions = [];
      if (subnet_id) conditions.push(eq(ipAddresses.subnetId, subnet_id));
      if (asset_id) conditions.push(eq(ipAddresses.assetId, asset_id));
      if (status) conditions.push(eq(ipAddresses.status, status));
      if (q) conditions.push(ilike(ipAddresses.notes, `%${q}%`));

      const where = conditions.length > 0 ? and(...conditions) : undefined;
      const [totalRow] = await db.select({ total: count() }).from(ipAddresses).where(where);
      const rows = await db
        .select({
          id: ipAddresses.id,
          subnetId: ipAddresses.subnetId,
          assetId: ipAddresses.assetId,
          ipAddress: ipAddresses.ipAddress,
          status: ipAddresses.status,
          notes: ipAddresses.notes,
          createdAt: ipAddresses.createdAt,
          subnetName: subnets.name,
          subnetCidr: subnets.cidr,
          assetHostname: assets.hostname,
        })
        .from(ipAddresses)
        .innerJoin(subnets, eq(ipAddresses.subnetId, subnets.id))
        .leftJoin(assets, and(eq(ipAddresses.assetId, assets.id), isNull(assets.deletedAt)))
        .where(where)
        .orderBy(desc(ipAddresses.createdAt))
        .limit(page_size)
        .offset(offset);

      return { data: rows, meta: { page, page_size, total: Number(totalRow?.total ?? 0) } };
    },
  );

  app.post(
    '/api/v1/ip-addresses',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['IPAM'],
        summary: 'Daftarkan IP ke dalam subnet (validasi IP ∈ CIDR & deteksi duplikat)',
        body: CreateIpSchema,
      },
    },
    async (request, reply) => {
      const body = CreateIpSchema.parse(request.body);
      const [subnet] = await db
        .select()
        .from(subnets)
        .where(eq(subnets.id, body.subnetId))
        .limit(1);
      if (!subnet) {
        throw new AppError(404, 'NOT_FOUND', 'Subnet tidak ditemukan');
      }

      if (!isIpInCidr(body.ipAddress, subnet.cidr)) {
        throw new AppError(
          400,
          'IP_OUT_OF_SUBNET',
          `IP ${body.ipAddress} berada di luar rentang subnet ${subnet.cidr}`,
        );
      }

      try {
        const [created] = await db
          .insert(ipAddresses)
          .values({
            subnetId: body.subnetId,
            assetId: body.assetId ?? null,
            ipAddress: body.ipAddress,
            status: body.status,
            notes: body.notes ?? null,
          })
          .returning();

        await audit(db, {
          actorUserId: request.auth?.user?.id,
          action: 'ip_address.create',
          entityType: 'ip_address',
          entityId: created?.id,
          diff: { subnetId: body.subnetId, ipAddress: body.ipAddress, status: body.status },
          ip: request.ip,
        });

        return reply.status(201).send({ data: created });
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            409,
            'DUPLICATE_IP',
            `IP ${body.ipAddress} sudah terdaftar di subnet ini`,
          );
        }
        throw err;
      }
    },
  );

  app.patch(
    '/api/v1/ip-addresses/:id',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['IPAM'],
        summary: 'Ubah status atau keterkaitan aset pada IP',
        params: IdParamSchema,
        body: UpdateIpSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const body = UpdateIpSchema.parse(request.body);

      const [existing] = await db
        .select()
        .from(ipAddresses)
        .where(eq(ipAddresses.id, id))
        .limit(1);
      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'IP address tidak ditemukan');
      }

      const [updated] = await db
        .update(ipAddresses)
        .set({
          ...(body.assetId !== undefined ? { assetId: body.assetId } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
          updatedAt: new Date(),
        })
        .where(eq(ipAddresses.id, id))
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'ip_address.update',
        entityType: 'ip_address',
        entityId: id,
        diff: body,
        ip: request.ip,
      });

      return { data: updated };
    },
  );

  app.delete(
    '/api/v1/ip-addresses/:id',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['IPAM'],
        summary: 'Hapus IP address (admin)',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [existing] = await db
        .select({ id: ipAddresses.id })
        .from(ipAddresses)
        .where(eq(ipAddresses.id, id))
        .limit(1);
      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'IP address tidak ditemukan');
      }
      await db.delete(ipAddresses).where(eq(ipAddresses.id, id));
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'ip_address.delete',
        entityType: 'ip_address',
        entityId: id,
        ip: request.ip,
      });
      return { ok: true };
    },
  );

  app.get(
    '/api/v1/ip-addresses/import/template',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['IPAM'],
        summary: 'Unduh template CSV import IP address',
      },
    },
    async (_request, reply) => {
      const csv = [
        'subnet_id,ip_address,status,notes',
        '<SUBNET_UUID>,10.10.1.10,used,Web server',
      ].join('\n');
      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', 'attachment; filename="ip-addresses-template.csv"')
        .send(csv);
    },
  );

  app.post(
    '/api/v1/ip-addresses/import',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['IPAM'],
        summary: 'Import CSV IP address dengan dry_run=true/false',
        querystring: ImportQuerySchema,
      },
    },
    async (request) => {
      const { dry_run } = request.query as z.infer<typeof ImportQuerySchema>;
      const file = await request.file();
      if (!file) {
        throw new AppError(400, 'VALIDATION_ERROR', 'File CSV wajib diunggah');
      }
      const rawRows = parseCsv((await file.toBuffer()).toString('utf8'));
      const allSubnets = await db.select().from(subnets);
      const subnetMap = new Map(allSubnets.map((s) => [s.id, s]));

      const RowSchema = z.object({
        subnet_id: z.string().uuid(),
        ip_address: z.string().trim().refine((v) => net.isIPv4(v), 'IPv4 tidak valid'),
        status: IpStatusSchema.default('used'),
        notes: z.string().optional(),
      });

      const validRows: Array<{ row: number; data: z.infer<typeof RowSchema> }> = [];
      const invalidRows: Array<{ row: number; errors: string[] }> = [];

      rawRows.forEach((raw, idx) => {
        const parsed = RowSchema.safeParse({
          ...raw,
          status: raw.status || undefined,
        });
        if (!parsed.success) {
          invalidRows.push({
            row: idx + 2,
            errors: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
          });
          return;
        }
        const sub = subnetMap.get(parsed.data.subnet_id);
        if (!sub) {
          invalidRows.push({ row: idx + 2, errors: ['subnet_id tidak ditemukan'] });
          return;
        }
        if (!isIpInCidr(parsed.data.ip_address, sub.cidr)) {
          invalidRows.push({
            row: idx + 2,
            errors: [`IP ${parsed.data.ip_address} di luar subnet ${sub.cidr}`],
          });
          return;
        }
        validRows.push({ row: idx + 2, data: parsed.data });
      });

      let inserted = 0;
      if (!dry_run && validRows.length > 0 && invalidRows.length === 0) {
        for (const item of validRows) {
          await db
            .insert(ipAddresses)
            .values({
              subnetId: item.data.subnet_id,
              ipAddress: item.data.ip_address,
              status: item.data.status,
              notes: item.data.notes || null,
            })
            .onConflictDoNothing();
          inserted++;
        }
        await audit(db, {
          actorUserId: request.auth?.user?.id,
          action: 'ip_address.import_csv',
          entityType: 'ip_address',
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
}
