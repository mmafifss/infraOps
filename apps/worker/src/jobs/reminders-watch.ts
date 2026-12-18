import { and, eq, isNotNull, isNull, lte, type Database } from '@infraops/db';
import { assets, documents, licenses, maintenanceTasks } from '@infraops/db';
import { processAlertEvent } from '../engine/alert-engine.js';

export async function runExpiryAndMaintenanceReminders(
  db: Database,
  secretKey: string,
  now = new Date(),
): Promise<number> {
  const thirtyDaysAhead = new Date(now.getTime() + 30 * 86_400_000);
  let sent = 0;

  // 1. Asset warranty H-30 / H-7
  const warranties = await db
    .select()
    .from(assets)
    .where(
      and(
        isNull(assets.deletedAt),
        isNotNull(assets.warrantyExpiry),
        lte(assets.warrantyExpiry, thirtyDaysAhead),
      ),
    );
  for (const a of warranties) {
    if (!a.warrantyExpiry) continue;
    const days = Math.ceil((a.warrantyExpiry.getTime() - now.getTime()) / 86_400_000);
    await processAlertEvent(
      db,
      secretKey,
      {
        source: 'warranty',
        sourceRefId: `warranty:${a.id}`,
        assetId: a.id,
        severity: days <= 7 ? 'critical' : 'warning',
        title: `Garansi aset akan habis (${days} hari): ${a.hostname}`,
        detail: { assetTag: a.assetTag, warrantyExpiry: a.warrantyExpiry.toISOString() },
        isProblem: true,
      },
      now,
    );
    sent++;
  }

  // 2. License expiry H-30 / H-7
  const expLicenses = await db
    .select()
    .from(licenses)
    .where(and(isNotNull(licenses.expiryDate), lte(licenses.expiryDate, thirtyDaysAhead)));
  for (const l of expLicenses) {
    if (!l.expiryDate) continue;
    const days = Math.ceil((l.expiryDate.getTime() - now.getTime()) / 86_400_000);
    await processAlertEvent(
      db,
      secretKey,
      {
        source: 'license',
        sourceRefId: `license:${l.id}`,
        assetId: l.assetId,
        severity: days <= 7 ? 'critical' : 'warning',
        title: `Lisensi akan habis (${days} hari): ${l.name}`,
        detail: { vendor: l.vendor, expiryDate: l.expiryDate.toISOString() },
        isProblem: true,
      },
      now,
    );
    sent++;
  }

  // 3. Maintenance tasks due <= 7 days
  const sevenDaysAhead = new Date(now.getTime() + 7 * 86_400_000);
  const dueTasks = await db
    .select()
    .from(maintenanceTasks)
    .where(lte(maintenanceTasks.nextDueAt, sevenDaysAhead));
  for (const t of dueTasks) {
    const days = Math.ceil((t.nextDueAt.getTime() - now.getTime()) / 86_400_000);
    await processAlertEvent(
      db,
      secretKey,
      {
        source: 'maintenance_task',
        sourceRefId: `maint_task:${t.id}`,
        assetId: t.assetId,
        severity: days <= 0 ? 'critical' : 'warning',
        title: `Jadwal maintenance aset (${days <= 0 ? 'Jatuh Tempo' : `H-${days}`}): ${t.title}`,
        detail: { nextDueAt: t.nextDueAt.toISOString() },
        isProblem: true,
      },
      now,
    );
    sent++;
  }

  // 4. Published documents due for review <= 14 days
  const fourteenDaysAhead = new Date(now.getTime() + 14 * 86_400_000);
  const dueDocs = await db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.status, 'published'),
        isNull(documents.deletedAt),
        isNotNull(documents.nextReviewAt),
        lte(documents.nextReviewAt, fourteenDaysAhead),
      ),
    );
  for (const d of dueDocs) {
    if (!d.nextReviewAt) continue;
    const days = Math.ceil((d.nextReviewAt.getTime() - now.getTime()) / 86_400_000);
    await processAlertEvent(
      db,
      secretKey,
      {
        source: 'doc_review',
        sourceRefId: `doc_review:${d.id}`,
        severity: 'info',
        title: `Dokumen perlu direview (${days <= 0 ? 'STALE' : `H-${days}`}): ${d.title}`,
        detail: { slug: d.slug, nextReviewAt: d.nextReviewAt.toISOString() },
        isProblem: true,
      },
      now,
    );
    sent++;
  }

  return sent;
}
