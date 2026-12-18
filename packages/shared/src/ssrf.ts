import dns from 'node:dns/promises';
import net from 'node:net';

export function isBlockedIp(ip: string, allowPrivateTargets: boolean): { blocked: boolean; reason?: string } {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const a = parts[0] ?? 0;
    const b = parts[1] ?? 0;

    // Loopback 127.0.0.0/8 & unspecified 0.0.0.0/8 - ALWAYS blocked
    if (a === 127 || a === 0) {
      return { blocked: true, reason: `Loopback/unspecified IP ${ip} tidak diizinkan` };
    }
    // Link-local & cloud metadata 169.254.0.0/16 - ALWAYS blocked
    if (a === 169 && b === 254) {
      return { blocked: true, reason: `Link-local/metadata IP ${ip} tidak diizinkan` };
    }
    // Multicast / reserved >= 224.0.0.0
    if (a >= 224) {
      return { blocked: true, reason: `Multicast/reserved IP ${ip} tidak diizinkan` };
    }
    // RFC1918 private ranges (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16)
    const isPrivate = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
    if (isPrivate && !allowPrivateTargets) {
      return { blocked: true, reason: `Private IP ${ip} ditolak oleh kebijakan SSRF` };
    }
    return { blocked: false };
  }

  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::' || lower.startsWith('fe80:') || lower.startsWith('::ffff:127.')) {
      return { blocked: true, reason: `Loopback/link-local IPv6 ${ip} tidak diizinkan` };
    }
    if (lower.startsWith('::ffff:169.254.')) {
      return { blocked: true, reason: `Metadata IPv6-mapped ${ip} tidak diizinkan` };
    }
    if ((lower.startsWith('fc') || lower.startsWith('fd')) && !allowPrivateTargets) {
      return { blocked: true, reason: `Private IPv6 ${ip} ditolak oleh kebijakan SSRF` };
    }
    return { blocked: false };
  }

  return { blocked: true, reason: `Alamat IP tidak valid: ${ip}` };
}

export async function validateProbeTarget(
  target: string,
  type: 'http' | 'ping' | 'tcp' | 'ssl',
  allowPrivateTargets: boolean,
): Promise<{ hostname: string; resolvedIp: string }> {
  let hostname = target.trim();

  if (type === 'http') {
    let parsed: URL;
    try {
      parsed = new URL(hostname);
    } catch {
      throw new Error(`URL tidak valid: ${target}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Skema URL tidak diizinkan: ${parsed.protocol}`);
    }
    hostname = parsed.hostname;
  } else {
    // Strip brackets from IPv6 literal if any
    hostname = hostname.replace(/^\[(.*)\]$/, '$1');
    if (!hostname || /[/?#\s@]/.test(hostname)) {
      throw new Error(`Target host tidak valid: ${target}`);
    }
  }

  if (net.isIP(hostname) !== 0) {
    const check = isBlockedIp(hostname, allowPrivateTargets);
    if (check.blocked) throw new Error(check.reason);
    return { hostname, resolvedIp: hostname };
  }

  const records = await dns.lookup(hostname, { all: true });
  if (records.length === 0) {
    throw new Error(`DNS lookup gagal untuk ${hostname}`);
  }
  for (const rec of records) {
    const check = isBlockedIp(rec.address, allowPrivateTargets);
    if (check.blocked) {
      throw new Error(check.reason);
    }
  }

  return { hostname, resolvedIp: records[0]!.address };
}
