import type { FastifyInstance } from 'fastify';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { z } from 'zod';
import { and, desc, eq, gte, inArray, isNotNull, isNull, lte, sql, type Database } from '@infraops/db';
import {
  assets,
  backupJobs,
  backupRuns,
  firewallRules,
  incidents,
  licenses,
  monitorDailyStats,
  monitors,
} from '@infraops/db';
import { sanitizeCsvCell } from '../lib/csv.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const ExecQuerySchema = z.object({
  format: z.enum(['json', 'csv', 'pdf']).default('json'),
});

const QrGridQuerySchema = z.object({
  cols: z.coerce.number().int().min(2).max(5).default(3),
  rows: z.coerce.number().int().min(2).max(10).default(6),
  ids: z.string().optional(),
});

async function gatherExecutiveSummary(db: Database) {
  const now = new Date();
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 86_400_000);
  const thirtyDaysAhead = new Date(now.getTime() + 30 * 86_400_000);

  const daily = await db
    .select({
      total: sql<number>`COALESCE(SUM(${monitorDailyStats.checksTotal}), 0)`,
      up: sql<number>`COALESCE(SUM(${monitorDailyStats.checksUp}), 0)`,
    })
    .from(monitorDailyStats)
    .where(sql`${monitorDailyStats.day} >= (CURRENT_DATE - INTERVAL '30 days')`);

  const totalChecks = Number(daily[0]?.total ?? 0);
  const upChecks = Number(daily[0]?.up ?? 0);
  const uptime30dPct = totalChecks > 0 ? Math.round((upChecks / totalChecks) * 10000) / 100 : 100;

  const resolvedIncidents = await db
    .select()
    .from(incidents)
    .where(and(eq(incidents.status, 'resolved'), gte(incidents.resolvedAt, thirtyDaysAgo)));
  const mttrSeconds =
    resolvedIncidents.length > 0
      ? Math.round(
          resolvedIncidents.reduce(
            (acc, i) =>
              acc + Math.max(0, ((i.resolvedAt?.getTime() ?? i.startedAt.getTime()) - i.startedAt.getTime()) / 1000),
            0,
          ) / resolvedIncidents.length,
        )
      : 0;

  const activeJobs = await db.select().from(backupJobs).where(eq(backupJobs.isActive, true));
  let backupSuccessCount = 0;
  for (const job of activeJobs) {
    const [latest] = await db
      .select()
      .from(backupRuns)
      .where(eq(backupRuns.jobId, job.id))
      .orderBy(desc(backupRuns.reportedAt))
      .limit(1);
    if (latest?.status === 'success') backupSuccessCount++;
  }
  const backupHealthyPct =
    activeJobs.length > 0 ? Math.round((backupSuccessCount / activeJobs.length) * 100) : 100;

  const expiringSsl = await db
    .select({ name: monitors.name, target: monitors.target, sslExpiryDate: monitors.sslExpiryDate })
    .from(monitors)
    .where(and(isNotNull(monitors.sslExpiryDate), lte(monitors.sslExpiryDate, thirtyDaysAhead)));

  const expiringWarranties = await db
    .select({ hostname: assets.hostname, assetTag: assets.assetTag, warrantyExpiry: assets.warrantyExpiry })
    .from(assets)
    .where(
      and(
        isNull(assets.deletedAt),
        isNotNull(assets.warrantyExpiry),
        lte(assets.warrantyExpiry, thirtyDaysAhead),
      ),
    );

  const expiringLicenses = await db
    .select({ name: licenses.name, vendor: licenses.vendor, expiryDate: licenses.expiryDate })
    .from(licenses)
    .where(and(isNotNull(licenses.expiryDate), lte(licenses.expiryDate, thirtyDaysAhead)));

  const fwReview = await db
    .select({
      serviceName: firewallRules.serviceName,
      portStart: firewallRules.portStart,
      status: firewallRules.status,
      reviewDueDate: firewallRules.reviewDueDate,
    })
    .from(firewallRules)
    .where(inArray(firewallRules.status, ['review_due', 'expired']));

  return {
    generatedAt: now.toISOString(),
    uptime30dPct,
    mttrSeconds,
    resolvedIncidents30d: resolvedIncidents.length,
    backupJobsTotal: activeJobs.length,
    backupHealthyPct,
    expiringSsl,
    expiringWarranties,
    expiringLicenses,
    fwReview,
  };
}

async function buildExecutivePdf(summary: Awaited<ReturnType<typeof gatherExecutiveSummary>>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(18).text('InfraOps Hub — Laporan Eksekutif Infrastruktur', { underline: true });
    doc.moveDown(0.4);
    doc.fontSize(9).fillColor('#555555').text(`Dibuat pada: ${summary.generatedAt}`);
    doc.moveDown(1);

    doc.fillColor('#000000').fontSize(12).text('Ringkasan KPI (30 Hari Terakhir)');
    doc.fontSize(10);
    doc.text(`• Uptime Global (30 hari): ${summary.uptime30dPct}%`);
    doc.text(`• MTTR (Insiden Resolved): ${Math.round(summary.mttrSeconds / 60)} menit (${summary.resolvedIncidents30d} insiden)`);
    doc.text(`• Backup Jobs Sehat: ${summary.backupHealthyPct}% (${summary.backupJobsTotal} job aktif)`);
    doc.moveDown(0.8);

    doc.fontSize(12).text(`Sertifikat SSL Akan Habis (<=30 hari): ${summary.expiringSsl.length}`);
    doc.fontSize(9);
    for (const s of summary.expiringSsl.slice(0, 15)) {
      doc.text(`  - ${s.name} (${s.target}) — ${s.sslExpiryDate?.toISOString().slice(0, 10)}`);
    }
    doc.moveDown(0.6);

    doc.fontSize(12).text(`Garansi Aset & Lisensi Akan Habis: ${summary.expiringWarranties.length + summary.expiringLicenses.length}`);
    doc.fontSize(9);
    for (const w of summary.expiringWarranties.slice(0, 15)) {
      doc.text(`  - [Aset] ${w.assetTag} ${w.hostname} — ${w.warrantyExpiry?.toISOString().slice(0, 10)}`);
    }
    for (const l of summary.expiringLicenses.slice(0, 15)) {
      doc.text(`  - [Lisensi] ${l.name} (${l.vendor ?? '-'}) — ${l.expiryDate?.toISOString().slice(0, 10)}`);
    }
    doc.moveDown(0.6);

    doc.fontSize(12).text(`Firewall Rules Perlu Review / Expired: ${summary.fwReview.length}`);
    doc.fontSize(9);
    for (const f of summary.fwReview.slice(0, 15)) {
      doc.text(`  - [${f.status.toUpperCase()}] ${f.serviceName} (port ${f.portStart})`);
    }

    doc.end();
  });
}

async function buildQrGridPdf(
  assetList: Array<{ id: string; hostname: string; assetTag: string }>,
  cols: number,
  rows: number,
  baseUrl: string,
): Promise<Buffer> {
  const qrBuffers = await Promise.all(
    assetList.map((a) =>
      QRCode.toBuffer(`${baseUrl.replace(/\/$/, '')}/assets?id=${a.id}&tag=${a.assetTag}`, {
        type: 'png',
        width: 140,
        margin: 1,
      }),
    ),
  );

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 24, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageW = doc.page.width - 48;
    const pageH = doc.page.height - 48;
    const cellW = pageW / cols;
    const cellH = pageH / rows;
    const perPage = cols * rows;

    assetList.forEach((asset, idx) => {
      if (idx > 0 && idx % perPage === 0) {
        doc.addPage();
      }
      const pos = idx % perPage;
      const col = pos % cols;
      const row = Math.floor(pos / cols);
      const x = 24 + col * cellW;
      const y = 24 + row * cellH;

      doc.rect(x + 2, y + 2, cellW - 4, cellH - 4).strokeColor('#cbd5e1').stroke();
      const qrSize = Math.min(cellW - 20, cellH - 36, 90);
      doc.image(qrBuffers[idx]!, x + (cellW - qrSize) / 2, y + 8, { width: qrSize, height: qrSize });
      doc.fontSize(8).fillColor('#000000').text(asset.assetTag, x + 4, y + qrSize + 12, {
        width: cellW - 8,
        align: 'center',
      });
      doc.fontSize(7).fillColor('#475569').text(asset.hostname, x + 4, y + qrSize + 22, {
        width: cellW - 8,
        align: 'center',
      });
    });

    doc.end();
  });
}

export function registerReportRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
  baseUrl: string,
) {
  app.get(
    '/api/v1/reports/executive',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Reports'],
        summary: 'Laporan eksekutif (JSON / CSV / PDF 1-3 halaman)',
        querystring: ExecQuerySchema,
      },
    },
    async (request, reply) => {
      const { format } = request.query as z.infer<typeof ExecQuerySchema>;
      const summary = await gatherExecutiveSummary(db);

      if (format === 'pdf') {
        const pdf = await buildExecutivePdf(summary);
        return reply
          .header('Content-Type', 'application/pdf')
          .header('Content-Disposition', 'attachment; filename="infraops-executive-report.pdf"')
          .send(pdf);
      }

      if (format === 'csv') {
        const lines = [
          'metric,value',
          `generated_at,${sanitizeCsvCell(summary.generatedAt)}`,
          `uptime_30d_pct,${sanitizeCsvCell(summary.uptime30dPct)}`,
          `mttr_seconds,${sanitizeCsvCell(summary.mttrSeconds)}`,
          `resolved_incidents_30d,${sanitizeCsvCell(summary.resolvedIncidents30d)}`,
          `backup_jobs_total,${sanitizeCsvCell(summary.backupJobsTotal)}`,
          `backup_healthy_pct,${sanitizeCsvCell(summary.backupHealthyPct)}`,
          `expiring_ssl_count,${sanitizeCsvCell(summary.expiringSsl.length)}`,
          `expiring_warranties_count,${sanitizeCsvCell(summary.expiringWarranties.length)}`,
          `expiring_licenses_count,${sanitizeCsvCell(summary.expiringLicenses.length)}`,
          `firewall_review_count,${sanitizeCsvCell(summary.fwReview.length)}`,
        ].join('\n');
        return reply
          .header('Content-Type', 'text/csv; charset=utf-8')
          .header('Content-Disposition', 'attachment; filename="infraops-executive-report.csv"')
          .send(lines);
      }

      return { data: summary };
    },
  );

  app.get(
    '/api/v1/assets/qr-labels.pdf',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Reports'],
        summary: 'Cetak label QR aset dalam grid A4 PDF (cols x rows konfigurabel)',
        querystring: QrGridQuerySchema,
      },
    },
    async (request, reply) => {
      const { cols, rows, ids } = request.query as z.infer<typeof QrGridQuerySchema>;
      const idList = ids ? ids.split(',').map((s) => s.trim()).filter(Boolean) : [];
      const conds = [isNull(assets.deletedAt)];
      if (idList.length > 0) {
        conds.push(inArray(assets.id, idList));
      }
      const assetList = await db
        .select({ id: assets.id, hostname: assets.hostname, assetTag: assets.assetTag })
        .from(assets)
        .where(and(...conds))
        .orderBy(assets.assetTag)
        .limit(100);

      const pdf = await buildQrGridPdf(assetList, cols, rows, baseUrl);
      return reply
        .header('Content-Type', 'application/pdf')
        .header('Content-Disposition', 'inline; filename="asset-qr-labels.pdf"')
        .send(pdf);
    },
  );
}
