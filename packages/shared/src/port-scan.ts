export interface DiscoveredPort {
  port: number;
  protocol: 'tcp' | 'udp';
  service: string;
}

export function parseOpenPortsFromSs(text: string): DiscoveredPort[] {
  const results: DiscoveredPort[] = [];
  const seen = new Set<string>();

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('State') || line.startsWith('Netid')) continue;

    // Example ss -tlnp lines:
    // LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=100,fd=3))
    // tcp LISTEN 0 511 [::]:443 [::]:* users:(("nginx",pid=200,fd=6))
    const protoMatch = line.match(/^(tcp|udp)\b/i);
    const protocol: 'tcp' | 'udp' = protoMatch?.[1]?.toLowerCase() === 'udp' ? 'udp' : 'tcp';

    const addrMatches = line.match(/(?:\[[^\]]+\]|[\d.*]+):(\d+)\b/g);
    if (!addrMatches || addrMatches.length === 0) continue;
    const localAddr = addrMatches[0];
    const portMatch = localAddr?.match(/:(\d+)$/);
    if (!portMatch) continue;
    const port = Number(portMatch[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;

    const procMatch = line.match(/\("([^"]+)"/);
    const service = procMatch?.[1] ?? 'unknown';
    const key = `${protocol}:${port}`;
    if (!seen.has(key)) {
      seen.add(key);
      results.push({ port, protocol, service });
    }
  }

  return results;
}

export function parseOpenPortsFromNmapXml(xml: string): DiscoveredPort[] {
  const results: DiscoveredPort[] = [];
  const seen = new Set<string>();

  // Match <port protocol="tcp" portid="22"><state state="open"...><service name="ssh"...>
  const portBlockRegex = /<port\s+protocol="(tcp|udp)"\s+portid="(\d+)"[^>]*>([\s\S]*?)<\/port>/gi;
  let match: RegExpExecArray | null;
  while ((match = portBlockRegex.exec(xml)) !== null) {
    const protocol = match[1]!.toLowerCase() as 'tcp' | 'udp';
    const port = Number(match[2]);
    const inner = match[3] ?? '';
    if (!/state="open"/i.test(inner)) continue;

    const svcMatch = inner.match(/<service\s+[^>]*name="([^"]+)"/i);
    const service = svcMatch?.[1] ?? 'unknown';
    const key = `${protocol}:${port}`;
    if (!seen.has(key)) {
      seen.add(key);
      results.push({ port, protocol, service });
    }
  }

  return results;
}
