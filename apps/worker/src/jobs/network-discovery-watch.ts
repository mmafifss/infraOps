import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Client } from 'ssh2';
import { and, desc, eq, ne, type Database } from '@infraops/db';
import {
  assets,
  changes,
  configSnapshots,
  discoveredHosts,
  discoveryScans,
  ipAddresses,
  networkDevices,
  subnets,
} from '@infraops/db';
import {
  decryptSecret,
  normalizeNetworkConfig,
  parseIpv4Cidr,
  sha256Hex,
} from '@infraops/shared';
import { processAlertEvent } from '../engine/alert-engine.js';

const VENDOR_COMMANDS: Record<string, string> = {
  cisco_ios: 'show running-config',
  mikrotik: '/export',
  juniper: 'show configuration',
  linux: 'cat /etc/network/interfaces /etc/netplan/*.yaml 2>/dev/null || ip addr',
  generic: 'show running-config',
};

const MAX_CONFIG_BYTES = 2 * 1024 * 1024;

export async function runSshConfigCommand(opts: {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
  command: string;
  expectedFingerprint: string | null;
  onFirstFingerprint: (fp: string) => Promise<void>;
}): Promise<string> {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    let stdout = '';
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      conn.end();
      if (err) reject(err);
      else resolve(stdout.slice(0, MAX_CONFIG_BYTES));
    };

    conn.on('ready', () => {
      conn.exec(opts.command, (err, stream) => {
        if (err) return finish(err);
        stream.on('data', (chunk: Buffer) => {
          if (stdout.length < MAX_CONFIG_BYTES) {
            stdout += chunk.toString('utf8');
          }
        });
        stream.on('close', () => finish());
      });
    });

    conn.on('error', (err) => finish(err));

    conn.connect({
      host: opts.host,
      port: opts.port,
      username: opts.username,
      password: opts.password,
      privateKey: opts.privateKey,
      readyTimeout: 15_000,
      hostHash: 'sha256',
      hostVerifier: (hashHex: string) => {
        if (!opts.expectedFingerprint) {
          void opts.onFirstFingerprint(hashHex);
          return true;
        }
        return hashHex === opts.expectedFingerprint;
      },
    });
  });
}

export async function saveConfigSnapshot(
  db: Database,
  secretKey: string,
  assetId: string,
  rawConfig: string,
  now = new Date(),
): Promise<{ saved: boolean; changed: boolean }> {
  const normalized = normalizeNetworkConfig(rawConfig);
  const hash = sha256Hex(normalized);

  const [prev] = await db
    .select()
    .from(configSnapshots)
    .where(eq(configSnapshots.assetId, assetId))
    .orderBy(desc(configSnapshots.capturedAt))
    .limit(1);

  if (prev && prev.contentSha256 === hash) {
    return { saved: false, changed: false };
  }

  const changed = Boolean(prev);
  await db.insert(configSnapshots).values({
    assetId,
    content: rawConfig.slice(0, MAX_CONFIG_BYTES),
    contentSha256: hash,
    sizeBytes: Buffer.byteLength(rawConfig, 'utf8'),
    capturedAt: now,
    changedFromPrevious: changed,
  });

  if (changed) {
    // D5-9: alert config_changed if no active in_progress change on this asset
    const activeChange = await db
      .select({ id: changes.id })
      .from(changes)
      .where(and(eq(changes.assetId, assetId), eq(changes.status, 'in_progress')))
      .limit(1);

    if (activeChange.length === 0) {
      await processAlertEvent(
        db,
        secretKey,
        {
          source: 'config_changed',
          sourceRefId: `config_changed:${assetId}`,
          assetId,
          severity: 'info',
          title: `Perubahan konfigurasi jaringan tanpa Change aktif`,
          detail: { assetId, newHash: hash },
          isProblem: true,
        },
        now,
      );
    }
  }

  return { saved: true, changed };
}

export async function collectNetworkDeviceBackup(
  db: Database,
  secretKey: string,
  assetId: string,
): Promise<{ saved: boolean; changed: boolean }> {
  const [dev] = await db
    .select()
    .from(networkDevices)
    .where(eq(networkDevices.assetId, assetId))
    .limit(1);
  if (!dev) throw new Error('Network device tidak ditemukan');

  const cred = JSON.parse(decryptSecret(dev.credentialEnc, secretKey)) as {
    username: string;
    password?: string;
    privateKey?: string;
  };
  const command = VENDOR_COMMANDS[dev.vendor] ?? VENDOR_COMMANDS.generic!;

  try {
    const output = await runSshConfigCommand({
      host: dev.sshHost,
      port: dev.sshPort,
      username: cred.username,
      password: cred.password,
      privateKey: cred.privateKey,
      command,
      expectedFingerprint: dev.hostKeyFingerprint,
      onFirstFingerprint: async (fp) => {
        await db
          .update(networkDevices)
          .set({ hostKeyFingerprint: fp, updatedAt: new Date() })
          .where(eq(networkDevices.assetId, assetId));
      },
    });

    const res = await saveConfigSnapshot(db, secretKey, assetId, output);
    await db
      .update(networkDevices)
      .set({ lastBackupAt: new Date(), lastBackupStatus: 'success', updatedAt: new Date() })
      .where(eq(networkDevices.assetId, assetId));
    return res;
  } catch (err) {
    await db
      .update(networkDevices)
      .set({
        lastBackupAt: new Date(),
        lastBackupStatus: err instanceof Error ? err.message : 'failed',
        updatedAt: new Date(),
      })
      .where(eq(networkDevices.assetId, assetId));
    throw err;
  }
}

export function parseNmapDiscoveryXml(xml: string): Array<{
  ipAddress: string;
  mac: string | null;
  hostnameRdns: string | null;
  openPorts: number[];
}> {
  const hosts: Array<{
    ipAddress: string;
    mac: string | null;
    hostnameRdns: string | null;
    openPorts: number[];
  }> = [];

  const hostRegex = /<host\b[^>]*>([\s\S]*?)<\/host>/gi;
  let m: RegExpExecArray | null;
  while ((m = hostRegex.exec(xml)) !== null) {
    const block = m[1] ?? '';
    if (!/<status\s+state="up"/i.test(block)) continue;
    const ipv4 = block.match(/<address\s+addr="([^"]+)"\s+addrtype="ipv4"/i)?.[1];
    if (!ipv4) continue;
    const mac = block.match(/<address\s+addr="([^"]+)"\s+addrtype="mac"/i)?.[1] ?? null;
    const hostnameRdns = block.match(/<hostname\s+name="([^"]+)"/i)?.[1] ?? null;
    const openPorts: number[] = [];
    const portRegex = /<port\s+protocol="(?:tcp|udp)"\s+portid="(\d+)"[^>]*>[\s\S]*?state="open"/gi;
    let pm: RegExpExecArray | null;
    while ((pm = portRegex.exec(block)) !== null) {
      openPorts.push(Number(pm[1]));
    }
    hosts.push({ ipAddress: ipv4, mac, hostnameRdns, openPorts });
  }
  return hosts;
}

export async function reconcileDiscoveryResults(
  db: Database,
  secretKey: string,
  scanId: string,
  subnetId: string,
  discovered: Array<{
    ipAddress: string;
    mac: string | null;
    hostnameRdns: string | null;
    openPorts: number[];
  }>,
  now = new Date(),
): Promise<{ newCount: number; knownCount: number; goneCount: number }> {
  const ipRows = await db
    .select()
    .from(ipAddresses)
    .where(eq(ipAddresses.subnetId, subnetId));
  const ipMap = new Map(ipRows.map((r) => [r.ipAddress, r]));

  const existingHosts = await db
    .select()
    .from(discoveredHosts)
    .where(eq(discoveredHosts.subnetId, subnetId));
  const existingMap = new Map(existingHosts.map((h) => [h.ipAddress, h]));
  const seenIps = new Set(discovered.map((d) => d.ipAddress));

  let newCount = 0;
  let knownCount = 0;
  let goneCount = 0;

  for (const host of discovered) {
    const ipEntry = ipMap.get(host.ipAddress);
    const prev = existingMap.get(host.ipAddress);
    const nextState =
      prev?.state === 'ignored'
        ? 'ignored'
        : ipEntry
          ? 'known'
          : 'new';

    if (nextState === 'new') newCount++;
    if (nextState === 'known') knownCount++;

    if (prev) {
      await db
        .update(discoveredHosts)
        .set({
          scanId,
          mac: host.mac ?? prev.mac,
          hostnameRdns: host.hostnameRdns ?? prev.hostnameRdns,
          openPorts: host.openPorts,
          lastSeenAt: now,
          missedScansCount: 0,
          state: nextState,
          matchedAssetId: ipEntry?.assetId ?? prev.matchedAssetId,
        })
        .where(eq(discoveredHosts.id, prev.id));
    } else {
      await db.insert(discoveredHosts).values({
        scanId,
        subnetId,
        ipAddress: host.ipAddress,
        mac: host.mac,
        hostnameRdns: host.hostnameRdns,
        openPorts: host.openPorts,
        firstSeenAt: now,
        lastSeenAt: now,
        missedScansCount: 0,
        state: nextState,
        matchedAssetId: ipEntry?.assetId ?? null,
      });
    }

    if (nextState === 'new') {
      await processAlertEvent(
        db,
        secretKey,
        {
          source: 'discovery',
          sourceRefId: `disc_new:${subnetId}:${host.ipAddress}`,
          severity: 'info',
          title: `Host tak terdaftar ditemukan: ${host.ipAddress}`,
          detail: { ipAddress: host.ipAddress, hostnameRdns: host.hostnameRdns, openPorts: host.openPorts },
          isProblem: true,
        },
        now,
      );
    }
  }

  for (const prev of existingHosts) {
    if (seenIps.has(prev.ipAddress) || prev.state === 'ignored') continue;
    const missed = prev.missedScansCount + 1;
    const nextState = missed >= 3 ? 'gone' : prev.state;
    if (nextState === 'gone') goneCount++;

    await db
      .update(discoveredHosts)
      .set({ missedScansCount: missed, state: nextState })
      .where(eq(discoveredHosts.id, prev.id));
  }

  return { newCount, knownCount, goneCount };
}

export async function runNmapDiscoveryScan(
  db: Database,
  secretKey: string,
  scanId: string,
): Promise<{ newCount: number; knownCount: number; goneCount: number }> {
  const [scan] = await db
    .select()
    .from(discoveryScans)
    .where(eq(discoveryScans.id, scanId))
    .limit(1);
  if (!scan) throw new Error('Discovery scan tidak ditemukan');

  const [subnet] = await db
    .select()
    .from(subnets)
    .where(eq(subnets.id, scan.subnetId))
    .limit(1);
  if (!subnet) throw new Error('Subnet tidak ditemukan');

  const parsed = parseIpv4Cidr(subnet.cidr);
  if (!parsed || parsed.prefix < 22) {
    throw new Error('Subnet terlalu besar untuk auto-discovery (maks /22)');
  }

  const args =
    scan.scanType === 'ping_sweep'
      ? ['-sn', '-oX', '-', '--max-rate', '100', subnet.cidr]
      : ['--top-ports', '100', '-T3', '-oX', '-', '--max-rate', '100', subnet.cidr];

  const xml = await new Promise<string>((resolve, reject) => {
    const child = spawn('nmap', args, { shell: false });
    let out = '';
    child.stdout.on('data', (d) => {
      out += String(d);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`nmap exit ${code}`));
    });
  });

  await db
    .update(discoveryScans)
    .set({ lastRunAt: new Date() })
    .where(eq(discoveryScans.id, scanId));

  const hosts = parseNmapDiscoveryXml(xml);
  return reconcileDiscoveryResults(db, secretKey, scanId, scan.subnetId, hosts);
}

// unused helper guard for sha256 if needed
export function hashStringSha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}
export { assets, ne };
