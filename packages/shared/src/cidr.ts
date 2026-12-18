import net from 'node:net';

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return (
    (((parts[0] ?? 0) << 24) |
      ((parts[1] ?? 0) << 16) |
      ((parts[2] ?? 0) << 8) |
      (parts[3] ?? 0)) >>>
    0
  );
}

export function intToIpv4(num: number): string {
  return [(num >>> 24) & 255, (num >>> 16) & 255, (num >>> 8) & 255, num & 255].join('.');
}

export function parseIpv4Cidr(cidr: string): { network: number; mask: number; prefix: number } | null {
  const [ipPart, prefixPart] = cidr.split('/');
  if (!ipPart || !prefixPart || net.isIPv4(ipPart) === false) return null;
  const prefix = Number(prefixPart);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const network = (ipv4ToInt(ipPart) & mask) >>> 0;
  return { network, mask, prefix };
}

export function isValidCidr(cidr: string): boolean {
  return parseIpv4Cidr(cidr) !== null;
}

export function isIpInCidr(ip: string, cidr: string): boolean {
  if (!net.isIPv4(ip)) return false;
  const parsed = parseIpv4Cidr(cidr);
  if (!parsed) return false;
  const ipInt = ipv4ToInt(ip);
  return ((ipInt & parsed.mask) >>> 0) === parsed.network;
}

export function getCidrHostCapacity(cidr: string): number {
  const parsed = parseIpv4Cidr(cidr);
  if (!parsed) return 0;
  const total = 2 ** (32 - parsed.prefix);
  if (parsed.prefix <= 30) return Math.max(0, total - 2);
  return total;
}

export function listCidrHosts(cidr: string, limit = 512): string[] {
  const parsed = parseIpv4Cidr(cidr);
  if (!parsed) return [];
  const total = 2 ** (32 - parsed.prefix);
  const startOffset = parsed.prefix <= 30 ? 1 : 0;
  const endOffset = parsed.prefix <= 30 ? total - 1 : total;
  const out: string[] = [];
  for (let i = startOffset; i < endOffset && out.length < limit; i++) {
    out.push(intToIpv4((parsed.network + i) >>> 0));
  }
  return out;
}
