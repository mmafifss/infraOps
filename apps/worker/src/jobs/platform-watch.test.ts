import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  alerts,
  assets,
  configSnapshots,
  createDb,
  cronMonitors,
  discoveredHosts,
  discoveryScans,
  eolCycles,
  eolProducts,
  escalationPolicies,
  escalationSteps,
  integrations,
  ipAddresses,
  lifecycleFindings,
  metricSamples,
  migrate,
  notificationChannels,
  sql,
  subnets,
  type Database,
  type DbPool,
} from '@infraops/db';
import { encryptSecret } from '@infraops/shared';
import { evaluateLifecycleFindings, runCapacityForecastJob } from './capacity-eol-watch.js';
import { runCronWatch } from './cron-watch.js';
import { runEscalationWatch } from './escalation-watch.js';
import { runIntegrationSync } from './integration-sync.js';
import {
  parseNmapDiscoveryXml,
  reconcileDiscoveryResults,
  saveConfigSnapshot,
} from './network-discovery-watch.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SECRET = Buffer.alloc(32, 3).toString('base64');

describe('Fase 5 Worker Jobs (5A, 5B, 5D, 5E, 5F)', () => {
  let db: Database;
  let pool: DbPool;

  beforeAll(async () => {
    const dbUrl =
      process.env.TEST_DATABASE_URL ??
      (process.env.CI ? process.env.DATABASE_URL : undefined) ??
      'postgresql://infraops:infraops@localhost:5433/infraops_test';
    const conn = createDb(dbUrl);
    db = conn.db;
    pool = conn.pool;
    await migrate(db, {
      migrationsFolder: path.resolve(__dirname, '../../../../packages/db/drizzle'),
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await db.execute(
      sql`TRUNCATE TABLE integration_sync_log, integrations, discovered_hosts, discovery_scans, config_snapshots, escalation_steps, escalation_policies, notification_channels, cron_runs, cron_monitors, lifecycle_findings, eol_cycles, eol_products, capacity_forecasts, metric_samples, alerts, ip_addresses, subnets, assets CASCADE`,
    );
  });

  it('5A: computes capacity forecast & detects OS EOL', async () => {
    const [asset] = await db
      .insert(assets)
      .values({ hostname: 'cap-srv', assetTag: 'IOH-995001', type: 'server', os: 'Ubuntu 20.04 LTS' })
      .returning();

    const now = new Date('2026-06-15T00:00:00Z');
    await db.insert(metricSamples).values(
      Array.from({ length: 8 }, (_, i) => ({
        assetId: asset!.id,
        cpuPct: 10,
        ramPct: 30,
        diskPct: { '/': 80 + i * 2 },
        sampledAt: new Date(now.getTime() - (7 - i) * 86_400_000),
      })),
    );

    const updated = await runCapacityForecastJob(db, SECRET, now);
    expect(updated).toBe(1);

    const [prod] = await db.insert(eolProducts).values({ slug: 'ubuntu', name: 'Ubuntu' }).returning();
    await db.insert(eolCycles).values({
      productId: prod!.id,
      cycle: '20.04',
      eolDate: new Date('2025-05-31T00:00:00Z'),
    });

    const findingsCount = await evaluateLifecycleFindings(db, SECRET, now);
    expect(findingsCount).toBe(1);
    const findings = await db.select().from(lifecycleFindings);
    expect(findings[0]?.kind).toBe('os_eol');
  });

  it('5B & 5D: detects missed cron and escalates un-acked alert', async () => {
    await db.insert(cronMonitors).values({
      name: 'hourly-etl',
      scheduleCron: '0 * * * *',
      timezone: 'UTC',
      graceMinutes: 10,
      isActive: true,
    });

    const now = new Date('2026-06-15T10:20:00Z');
    const cronRes = await runCronWatch(db, SECRET, now);
    expect(cronRes.missed).toBe(1);

    const [ch] = await db
      .insert(notificationChannels)
      .values({
        name: 'Esc Webhook',
        type: 'webhook',
        configEnc: encryptSecret(
          JSON.stringify({ type: 'webhook', url: 'https://example.com/esc' }),
          SECRET,
        ),
      })
      .returning();

    const [pol] = await db
      .insert(escalationPolicies)
      .values({ name: 'Default Esc', isDefault: true })
      .returning();
    await db.insert(escalationSteps).values({
      policyId: pol!.id,
      stepOrder: 1,
      delayMinutes: 5,
      targetType: 'channel',
      targetId: ch!.id,
    });

    await db.insert(alerts).values({
      source: 'monitor',
      sourceRefId: 'm-esc',
      severity: 'critical',
      fingerprint: 'fp-esc-1',
      title: 'Unacked Alert',
      detail: {},
      state: 'firing',
      firstFiredAt: new Date(now.getTime() - 10 * 60_000),
      escalationPolicyId: pol!.id,
    });

    const sendMock = vi.fn().mockResolvedValue(undefined);
    const escalated = await runEscalationWatch(db, SECRET, now, sendMock);
    expect(escalated).toBe(1);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it('5E & 5F: deduplicates normalized config snapshots, reconciles nmap discovery, and syncs Proxmox VMs', async () => {
    const [asset] = await db
      .insert(assets)
      .values({ hostname: 'sw-core-01', assetTag: 'IOH-995002', type: 'switch' })
      .returning();

    const s1 = await saveConfigSnapshot(
      db,
      SECRET,
      asset!.id,
      '! Last configuration change at 10:00\nhostname sw-core-01\n',
    );
    expect(s1.saved).toBe(true);

    // Only timestamp changed -> deduped!
    const s2 = await saveConfigSnapshot(
      db,
      SECRET,
      asset!.id,
      '! Last configuration change at 11:00\nhostname sw-core-01\n',
    );
    expect(s2.saved).toBe(false);

    // Real config change -> saved + config_changed alert!
    const s3 = await saveConfigSnapshot(
      db,
      SECRET,
      asset!.id,
      'hostname sw-core-01\nvlan 100\n',
    );
    expect(s3.saved).toBe(true);
    expect(s3.changed).toBe(true);
    expect(await db.select().from(configSnapshots)).toHaveLength(2);

    const [sub] = await db
      .insert(subnets)
      .values({ name: 'LAN', cidr: '10.50.0.0/24', site: 'HQ' })
      .returning();
    await db
      .insert(ipAddresses)
      .values({ subnetId: sub!.id, assetId: asset!.id, ipAddress: '10.50.0.10', status: 'used' });
    const [scan] = await db
      .insert(discoveryScans)
      .values({ subnetId: sub!.id, scanType: 'ping_sweep' })
      .returning();

    const xml = `
      <nmaprun>
        <host><status state="up"/><address addr="10.50.0.10" addrtype="ipv4"/></host>
        <host><status state="up"/><address addr="10.50.0.99" addrtype="ipv4"/><hostname name="rogue.local"/></host>
      </nmaprun>
    `;
    const parsed = parseNmapDiscoveryXml(xml);
    const rec = await reconcileDiscoveryResults(db, SECRET, scan!.id, sub!.id, parsed);
    expect(rec.knownCount).toBe(1);
    expect(rec.newCount).toBe(1);
    expect(await db.select().from(discoveredHosts)).toHaveLength(2);

    const [intRow] = await db
      .insert(integrations)
      .values({
        type: 'proxmox',
        name: 'HomeLab PVE',
        baseUrl: 'https://pve.local:8006',
        credentialEnc: encryptSecret('PVEAPIToken=a!b=c', SECRET),
      })
      .returning();

    const syncRes = await runIntegrationSync(db, SECRET, intRow!.id, {
      listVMs: async () => [
        { externalId: '201', name: 'k8s-worker-01', status: 'running' },
      ],
    });
    expect(syncRes.created).toBe(1);
  });
});
