import { describe, expect, it } from 'vitest';
import { parseRawLogLine } from './log-parser.js';

describe('parseRawLogLine (T-306)', () => {
  it('parses sshd failed and accepted password lines', () => {
    const fail = parseRawLogLine(
      'Dec 18 10:00:01 prod-01 sshd[1234]: Failed password for root from 203.0.113.50 port 51234 ssh2',
    );
    expect(fail.source).toBe('ssh');
    expect(fail.eventType).toBe('brute_force');
    expect(fail.sourceIp).toBe('203.0.113.50');
    expect(fail.destPort).toBe(22);

    const ok = parseRawLogLine(
      'Dec 18 10:01:00 prod-01 sshd[1235]: Accepted publickey for deploy from 10.10.1.5 port 44444 ssh2',
    );
    expect(ok.eventType).toBe('other');
    expect(ok.sourceIp).toBe('10.10.1.5');
  });

  it('parses nginx combined 5xx and UFW block lines', () => {
    const nginx = parseRawLogLine(
      '10.10.1.25 - - [18/Dec/2026:10:02:00 +0700] "GET /api/orders HTTP/1.1" 502 157 "-" "curl/8.0"',
    );
    expect(nginx.source).toBe('nginx');
    expect(nginx.eventType).toBe('http_5xx');
    expect(nginx.statusCode).toBe(502);
    expect(nginx.sourceIp).toBe('10.10.1.25');

    const ufw = parseRawLogLine(
      'Dec 18 10:03:00 gw kernel: [UFW BLOCK] IN=eth0 OUT= SRC=198.51.100.77 DST=10.0.0.1 PROTO=TCP DPT=3306',
    );
    expect(ufw.source).toBe('firewall');
    expect(ufw.eventType).toBe('port_scan');
    expect(ufw.sourceIp).toBe('198.51.100.77');
    expect(ufw.destPort).toBe(3306);
  });
});
