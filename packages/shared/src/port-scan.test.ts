import { describe, expect, it } from 'vitest';
import { parseOpenPortsFromNmapXml, parseOpenPortsFromSs } from './port-scan.js';

describe('port-scan parsers (T-304)', () => {
  it('parses ss -tlnp output', () => {
    const sample = [
      'State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process',
      'LISTEN 0      128    0.0.0.0:22         0.0.0.0:*         users:(("sshd",pid=512,fd=3))',
      'LISTEN 0      511    [::]:443           [::]:*            users:(("nginx",pid=810,fd=6))',
    ].join('\n');
    expect(parseOpenPortsFromSs(sample)).toEqual([
      { port: 22, protocol: 'tcp', service: 'sshd' },
      { port: 443, protocol: 'tcp', service: 'nginx' },
    ]);
  });

  it('parses nmap -oX XML output', () => {
    const xml = `
      <nmaprun>
        <host><ports>
          <port protocol="tcp" portid="80"><state state="open"/><service name="http"/></port>
          <port protocol="tcp" portid="8080"><state state="closed"/><service name="http-proxy"/></port>
          <port protocol="udp" portid="53"><state state="open"/><service name="domain"/></port>
        </ports></host>
      </nmaprun>
    `;
    expect(parseOpenPortsFromNmapXml(xml)).toEqual([
      { port: 80, protocol: 'tcp', service: 'http' },
      { port: 53, protocol: 'udp', service: 'domain' },
    ]);
  });
});
