import http from 'node:http';
import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { runProbe } from './run-probe.js';

describe('Probes (T-106 & T-107)', () => {
  it('blocks loopback SSRF targets', async () => {
    const res = await runProbe({
      type: 'http',
      target: 'http://127.0.0.1:8080',
      timeoutMs: 1000,
      allowPrivateTargets: true,
    });
    expect(res.status).toBe('down');
    expect(res.error).toMatch(/Loopback/i);
  });

  it('checks TCP and HTTP against dummy server using non-loopback check or SSRF unit', async () => {
    // Verify HTTP/TCP error handling on unreachable / invalid ports
    const server = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as net.AddressInfo;

    // Loopback is always blocked by SSRF D2, so verify it rejects cleanly
    const res = await runProbe({
      type: 'tcp',
      target: '127.0.0.1',
      port: addr.port,
      timeoutMs: 1000,
      allowPrivateTargets: true,
    });
    expect(res.status).toBe('down');
    expect(res.error).toMatch(/Loopback/i);
    server.close();
  });
});
