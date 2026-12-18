import type { FastifyInstance } from 'fastify';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { and, count, desc, eq, gte, lte, ne, type Database } from '@infraops/db';
import { assets, firewallRuleHistory, firewallRules } from '@infraops/db';
import {
  isValidCidr,
  PaginationQuerySchema,
  parseOpenPortsFromNmapXml,
  parseOpenPortsFromSs,
} from '@infraops/shared';
import { audit } from '../lib/audit.js';
import { sanitizeCsvCell } from '../lib/csv.js';
import { AppError } from '../lib/errors.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const FirewallStatusSchema = z.enum(['active', 'review_due', 'expired', 'closed']);

const ListFirewallQuerySchema = PaginationQuerySchema.extend({
  asset_id: z.string().uuid().optional(),
  status: FirewallStatusSchema.optional(),
  port: z.coerce.number().int().min(1).max(65535).optional(),
});

const CreateFirewallRuleSchema = z
  .object({
    assetId: z.string().uuid(),
    portStart: z.number().int().min(1).max(65535),
    portEnd: z.number().int().min(1).max(65535).optional(),
    protocol: z.enum(['tcp', 'udp', 'any']).default('tcp'),
    direction: z.enum(['inbound', 'outbound']).default('inbound'),
    sourceCidr: z.string().trim().refine(isValidCidr, 'CIDR sumber tidak valid (contoh: 10.0.0.0/8)'),
    serviceName: z.string().trim().min(1).max(120),
    ownerUserId: z.string().uuid().nullable().optional(),
    justification: z.string().trim().min(1).max(2000),
    isTemporary: z.boolean().default(false),
    reviewDueDate: z.string().datetime().nullable().optional(),
  })
  .refine((d) => (d.portEnd ?? d.portStart) >= d.portStart, {
    message: 'portEnd harus >= portStart',
    path: ['portEnd'],
  })
  .refine((d) => !d.isTemporary || Boolean(d.reviewDueDate), {
    message: 'reviewDueDate wajib diisi untuk firewall rule sementara (temporary)',
    path: ['reviewDueDate'],
  });

const ReviewFirewallSchema = z
  .object({
    action: z.enum(['extend', 'approve', 'close']),
    newReviewDueDate: z.string().datetime().optional(),
    note: z.string().trim().max(1000).optional(),
  })
  .refine((d) => d.action !== 'extend' || Boolean(d.newReviewDueDate), {
    message: 'newReviewDueDate wajib diisi untuk aksi extend',
    path: ['newReviewDueDate'],
  });

const ScanCompareSchema = z.object({
  assetId: z.string().uuid(),
  format: z.enum(['ss', 'nmap_xml']),
  content: z.string().min(1).max(500_000),
});

const ExportQuerySchema = z.object({
  format: z.enum(['csv', 'pdf']).default('csv'),
  asset_id: z.string().uuid().optional(),
});

const IdParamSchema = z.object({ id: z.string().uuid() });

async function buildFirewallPdf(
  rows: Array<{
    hostname: string;
    serviceName: string;
    protocol: string;
    portStart: number;
    portEnd: number;
    sourceCidr: string;
    status: string;
    justification: string;
  }>,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 36, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(16).text('InfraOps Hub — Laporan Audit Firewall', { underline: true });
    doc.moveDown(0.5);
    doc.fontSize(9).fillColor('#555555').text(`Dicetak: ${new Date().toISOString()}`);
    doc.moveDown(1);

    doc.fillColor('#000000').fontSize(9);
    for (const r of rows) {
      const portStr = r.portStart === r.portEnd ? `${r.portStart}` : `${r.portStart}-${r.portEnd}`;
      doc
        .font('Helvetica-Bold')
        .text(`[${r.status.toUpperCase()}] ${r.hostname} — ${r.serviceName} (${r.protocol}/${portStr})`);
      doc
        .font('Helvetica')
        .text(`Sumber: ${r.sourceCidr} | Justifikasi: ${r.justification}`);
      doc.moveDown(0.4);
    }

    doc.end();
  });
}

export function registerFirewallRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
) {
  app.get(
    '/api/v1/firewall-rules',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Firewall'],
        summary: 'Daftar firewall rules dengan filter aset/status/port',
        querystring: ListFirewallQuerySchema,
      },
    },
    async (request) => {
      const { page, page_size, asset_id, status, port } = ListFirewallQuerySchema.parse(
        request.query,
      );
      const offset = (page - 1) * page_size;
      const conds = [];
      if (asset_id) conds.push(eq(firewallRules.assetId, asset_id));
      if (status) conds.push(eq(firewallRules.status, status));
      if (port !== undefined) {
        conds.push(lte(firewallRules.portStart, port));
        conds.push(gte(firewallRules.portEnd, port));
      }

      const where = conds.length > 0 ? and(...conds) : undefined;
      const [totalRow] = await db.select({ total: count() }).from(firewallRules).where(where);
      const rows = await db
        .select({
          id: firewallRules.id,
          assetId: firewallRules.assetId,
          assetHostname: assets.hostname,
          portStart: firewallRules.portStart,
          portEnd: firewallRules.portEnd,
          protocol: firewallRules.protocol,
          direction: firewallRules.direction,
          sourceCidr: firewallRules.sourceCidr,
          serviceName: firewallRules.serviceName,
          ownerUserId: firewallRules.ownerUserId,
          justification: firewallRules.justification,
          isTemporary: firewallRules.isTemporary,
          reviewDueDate: firewallRules.reviewDueDate,
          status: firewallRules.status,
          closedAt: firewallRules.closedAt,
          createdAt: firewallRules.createdAt,
        })
        .from(firewallRules)
        .innerJoin(assets, eq(firewallRules.assetId, assets.id))
        .where(where)
        .orderBy(desc(firewallRules.createdAt))
        .limit(page_size)
        .offset(offset);

      return { data: rows, meta: { page, page_size, total: Number(totalRow?.total ?? 0) } };
    },
  );

  app.get(
    '/api/v1/firewall-rules/export',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Firewall'],
        summary: 'Export laporan firewall audit ke CSV (sanitasi injection) atau PDF',
        querystring: ExportQuerySchema,
      },
    },
    async (request, reply) => {
      const { format, asset_id } = request.query as z.infer<typeof ExportQuerySchema>;
      const where = asset_id ? eq(firewallRules.assetId, asset_id) : undefined;

      const rows = await db
        .select({
          id: firewallRules.id,
          hostname: assets.hostname,
          serviceName: firewallRules.serviceName,
          protocol: firewallRules.protocol,
          direction: firewallRules.direction,
          portStart: firewallRules.portStart,
          portEnd: firewallRules.portEnd,
          sourceCidr: firewallRules.sourceCidr,
          isTemporary: firewallRules.isTemporary,
          reviewDueDate: firewallRules.reviewDueDate,
          status: firewallRules.status,
          justification: firewallRules.justification,
        })
        .from(firewallRules)
        .innerJoin(assets, eq(firewallRules.assetId, assets.id))
        .where(where)
        .orderBy(desc(firewallRules.createdAt));

      if (format === 'pdf') {
        const pdf = await buildFirewallPdf(rows);
        return reply
          .header('Content-Type', 'application/pdf')
          .header('Content-Disposition', 'attachment; filename="firewall-audit.pdf"')
          .send(pdf);
      }

      const header =
        'hostname,service_name,protocol,direction,port_start,port_end,source_cidr,is_temporary,review_due_date,status,justification';
      const lines = rows.map((r) =>
        [
          sanitizeCsvCell(r.hostname),
          sanitizeCsvCell(r.serviceName),
          sanitizeCsvCell(r.protocol),
          sanitizeCsvCell(r.direction),
          sanitizeCsvCell(r.portStart),
          sanitizeCsvCell(r.portEnd),
          sanitizeCsvCell(r.sourceCidr),
          sanitizeCsvCell(r.isTemporary),
          sanitizeCsvCell(r.reviewDueDate ? r.reviewDueDate.toISOString() : ''),
          sanitizeCsvCell(r.status),
          sanitizeCsvCell(r.justification),
        ].join(','),
      );

      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', 'attachment; filename="firewall-audit.csv"')
        .send([header, ...lines].join('\n'));
    },
  );

  app.post(
    '/api/v1/firewall-rules/scan-compare',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Firewall'],
        summary: 'Bandingkan port terbuka (ss -tlnp / nmap -oX) dengan katalog firewall rules',
        body: ScanCompareSchema,
      },
    },
    async (request) => {
      const body = ScanCompareSchema.parse(request.body);
      const discovered =
        body.format === 'ss'
          ? parseOpenPortsFromSs(body.content)
          : parseOpenPortsFromNmapXml(body.content);

      const rules = await db
        .select()
        .from(firewallRules)
        .where(and(eq(firewallRules.assetId, body.assetId), ne(firewallRules.status, 'closed')));

      const matched: Array<{ port: number; protocol: string; service: string; ruleId: string }> = [];
      const unrecorded: Array<{ port: number; protocol: string; service: string; finding: string }> =
        [];

      for (const item of discovered) {
        const match = rules.find(
          (r) =>
            (r.protocol === 'any' || r.protocol === item.protocol) &&
            item.port >= r.portStart &&
            item.port <= r.portEnd,
        );
        if (match) {
          matched.push({ ...item, ruleId: match.id });
        } else {
          unrecorded.push({ ...item, finding: 'port terbuka tak tercatat' });
        }
      }

      return {
        data: {
          totalDiscovered: discovered.length,
          matchedCount: matched.length,
          unrecordedCount: unrecorded.length,
          matched,
          unrecorded,
        },
      };
    },
  );

  app.get(
    '/api/v1/firewall-rules/:id',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Firewall'],
        summary: 'Detail firewall rule beserta riwayat review/perubahan',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [rule] = await db.select().from(firewallRules).where(eq(firewallRules.id, id)).limit(1);
      if (!rule) {
        throw new AppError(404, 'NOT_FOUND', 'Firewall rule tidak ditemukan');
      }
      const history = await db
        .select()
        .from(firewallRuleHistory)
        .where(eq(firewallRuleHistory.ruleId, id))
        .orderBy(desc(firewallRuleHistory.at));

      return { data: { ...rule, history } };
    },
  );

  app.post(
    '/api/v1/firewall-rules',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Firewall'],
        summary: 'Buat firewall rule baru (reviewDueDate wajib untuk temporary)',
        body: CreateFirewallRuleSchema,
      },
    },
    async (request, reply) => {
      const body = CreateFirewallRuleSchema.parse(request.body);
      const [created] = await db
        .insert(firewallRules)
        .values({
          assetId: body.assetId,
          portStart: body.portStart,
          portEnd: body.portEnd ?? body.portStart,
          protocol: body.protocol,
          direction: body.direction,
          sourceCidr: body.sourceCidr,
          serviceName: body.serviceName,
          ownerUserId: body.ownerUserId ?? request.auth?.user?.id ?? null,
          justification: body.justification,
          isTemporary: body.isTemporary,
          createdBy: request.auth?.user?.id ?? null,
          reviewDueDate: body.reviewDueDate ? new Date(body.reviewDueDate) : null,
          status: 'active',
        })
        .returning();

      if (created) {
        await db.insert(firewallRuleHistory).values({
          ruleId: created.id,
          action: 'created',
          actorId: request.auth?.user?.id ?? null,
          note: body.justification,
        });
      }

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'firewall_rule.create',
        entityType: 'firewall_rule',
        entityId: created?.id,
        diff: { serviceName: body.serviceName, portStart: body.portStart },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );

  app.post(
    '/api/v1/firewall-rules/:id/review',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Firewall'],
        summary: 'Review firewall rule: extend / approve / close',
        params: IdParamSchema,
        body: ReviewFirewallSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const body = ReviewFirewallSchema.parse(request.body);
      const [existing] = await db
        .select()
        .from(firewallRules)
        .where(eq(firewallRules.id, id))
        .limit(1);
      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'Firewall rule tidak ditemukan');
      }

      const now = new Date();
      const updates: Partial<typeof firewallRules.$inferInsert> = { updatedAt: now };
      let historyAction: 'extended' | 'approved' | 'closed' = 'approved';

      if (body.action === 'extend') {
        updates.reviewDueDate = new Date(body.newReviewDueDate!);
        updates.status = 'active';
        historyAction = 'extended';
      } else if (body.action === 'approve') {
        updates.status = 'active';
        historyAction = 'approved';
      } else {
        updates.status = 'closed';
        updates.closedAt = now;
        historyAction = 'closed';
      }

      const [updated] = await db
        .update(firewallRules)
        .set(updates)
        .where(eq(firewallRules.id, id))
        .returning();

      await db.insert(firewallRuleHistory).values({
        ruleId: id,
        action: historyAction,
        actorId: request.auth?.user?.id ?? null,
        note: body.note ?? null,
        at: now,
      });

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: `firewall_rule.${body.action}`,
        entityType: 'firewall_rule',
        entityId: id,
        diff: body,
        ip: request.ip,
      });

      return { data: updated };
    },
  );
}
