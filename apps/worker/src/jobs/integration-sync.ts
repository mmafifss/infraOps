import { and, eq, sql, type Database } from '@infraops/db';
import { assets, integrationSyncLog, integrations } from '@infraops/db';
import {
  decryptSecret,
  ProxmoxAdapter,
  VMwareAdapter,
  type IntegrationAdapter,
} from '@infraops/shared';

export async function runIntegrationSync(
  db: Database,
  secretKey: string,
  integrationId: string,
  adapterOverride?: IntegrationAdapter,
): Promise<{ created: number; updated: number; retired: number }> {
  const [intRow] = await db
    .select()
    .from(integrations)
    .where(eq(integrations.id, integrationId))
    .limit(1);
  if (!intRow) throw new Error('Integration tidak ditemukan');

  const startedAt = new Date();
  let adapter = adapterOverride;
  if (!adapter) {
    const cred = decryptSecret(intRow.credentialEnc, secretKey);
    adapter =
      intRow.type === 'proxmox'
        ? new ProxmoxAdapter(intRow.baseUrl, cred)
        : new VMwareAdapter(intRow.baseUrl, cred);
  }

  let created = 0;
  let updated = 0;
  let retired = 0;

  try {
    const vms = await adapter.listVMs();
    const seenIds = new Set(vms.map((v) => v.externalId));
    const sourceKey = `${intRow.type}:${intRow.id}`;

    for (const vm of vms) {
      const [existing] = await db
        .select()
        .from(assets)
        .where(and(eq(assets.externalSource, sourceKey), eq(assets.externalId, vm.externalId)))
        .limit(1);

      const mappedStatus = vm.status === 'running' ? 'active' : 'spare';
      if (existing) {
        // D5-11: Do not overwrite human fields (location, ownerUserId, notes)
        await db
          .update(assets)
          .set({
            hostname: vm.name,
            status: mappedStatus,
            ...(vm.os ? { os: vm.os } : {}),
            updatedAt: new Date(),
          })
          .where(eq(assets.id, existing.id));
        updated++;
      } else {
        const seqRes = await db.execute(
          sql`SELECT nextval(pg_get_serial_sequence('assets', 'seq_num')) AS seq`,
        );
        const seq = Number((seqRes.rows[0] as { seq?: string | number } | undefined)?.seq ?? 1);
        const assetTag = `IOH-${String(seq).padStart(6, '0')}`;

        await db.insert(assets).values({
          hostname: vm.name,
          assetTag,
          type: 'vm',
          status: mappedStatus,
          os: vm.os ?? null,
          externalSource: sourceKey,
          externalId: vm.externalId,
        });
        created++;
      }
    }

    // Mark missing VMs as retired
    const existingSynced = await db
      .select()
      .from(assets)
      .where(eq(assets.externalSource, sourceKey));
    for (const a of existingSynced) {
      if (a.externalId && !seenIds.has(a.externalId) && a.status !== 'retired') {
        await db
          .update(assets)
          .set({ status: 'retired', updatedAt: new Date() })
          .where(eq(assets.id, a.id));
        retired++;
      }
    }

    await db.insert(integrationSyncLog).values({
      integrationId,
      startedAt,
      finishedAt: new Date(),
      createdCount: created,
      updatedCount: updated,
      retiredCount: retired,
    });
    await db
      .update(integrations)
      .set({ lastSyncedAt: new Date(), lastStatus: 'ok', updatedAt: new Date() })
      .where(eq(integrations.id, integrationId));

    return { created, updated, retired };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await db.insert(integrationSyncLog).values({
      integrationId,
      startedAt,
      finishedAt: new Date(),
      error: msg,
    });
    await db
      .update(integrations)
      .set({ lastSyncedAt: new Date(), lastStatus: msg, updatedAt: new Date() })
      .where(eq(integrations.id, integrationId));
    throw err;
  }
}
