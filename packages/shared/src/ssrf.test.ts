import { describe, expect, it } from 'vitest';
import { isBlockedIp, validateProbeTarget } from './ssrf.js';

describe('SSRF protection', () => {
  it('always blocks loopback and cloud metadata IPs', () => {
    expect(isBlockedIp('127.0.0.1', true).blocked).toBe(true);
    expect(isBlockedIp('169.254.169.254', true).blocked).toBe(true);
    expect(isBlockedIp('::1', true).blocked).toBe(true);
  });

  it('respects allowPrivateTargets for RFC1918', () => {
    expect(isBlockedIp('10.10.1.5', true).blocked).toBe(false);
    expect(isBlockedIp('10.10.1.5', false).blocked).toBe(true);
    expect(isBlockedIp('192.168.1.10', false).blocked).toBe(true);
  });

  it('rejects non-http schemes and metadata URLs', async () => {
    await expect(validateProbeTarget('file:///etc/passwd', 'http', true)).rejects.toThrow();
    await expect(
      validateProbeTarget('http://169.254.169.254/latest/meta-data', 'http', true),
    ).rejects.toThrow();
  });
});
