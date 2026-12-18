import { spawn } from 'node:child_process';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { isBlockedIp, validateProbeTarget } from '@infraops/shared';

export interface ProbeResult {
  status: 'up' | 'down';
  latencyMs: number;
  statusCode: number | null;
  error: string | null;
  sslExpiryDate?: Date | null;
  sslIssuer?: string | null;
  sslDaysRemaining?: number | null;
}

export interface ProbeConfig {
  type: 'http' | 'ping' | 'tcp' | 'ssl';
  target: string;
  port?: number | null;
  expectedStatus?: string;
  keyword?: string | null;
  timeoutMs: number;
  allowPrivateTargets: boolean;
}

function matchesExpectedStatus(code: number, spec: string): boolean {
  const parts = spec.split(',').map((s) => s.trim());
  for (const part of parts) {
    if (part.includes('-')) {
      const [minS, maxS] = part.split('-');
      const min = Number(minS);
      const max = Number(maxS);
      if (Number.isFinite(min) && Number.isFinite(max) && code >= min && code <= max) {
        return true;
      }
    } else if (Number(part) === code) {
      return true;
    }
  }
  return false;
}

function safeHttpGet(
  targetUrl: string,
  timeoutMs: number,
  allowPrivateTargets: boolean,
): Promise<{ status: number; location: string | null; bodyText: string }> {
  const parsed = new URL(targetUrl);
  const client = parsed.protocol === 'https:' ? https : http;
  const safeLookup: typeof dns.lookup = ((hostname: string, options: unknown, cb: unknown) => {
    const callback = (typeof options === 'function' ? options : cb) as (
      err: NodeJS.ErrnoException | null,
      address: string | dns.LookupAddress[],
      family?: number,
    ) => void;
    const opts = (typeof options === 'object' && options !== null ? options : {}) as dns.LookupOptions;
    dns.lookup(hostname, opts, (err, address, family) => {
      if (err) return callback(err, '');
      const addrs = Array.isArray(address) ? address.map((a) => a.address) : [address];
      for (const ip of addrs) {
        if (isBlockedIp(ip, allowPrivateTargets)) {
          return callback(new Error(`SSRF blocked IP: ${ip}`), '');
        }
      }
      return callback(null, address, family);
    });
  }) as typeof dns.lookup;

  return new Promise((resolve, reject) => {
    const req = client.request(
      parsed,
      { method: 'GET', timeout: timeoutMs, lookup: safeLookup },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        const limit = 64 * 1024;
        res.on('data', (chunk: Buffer) => {
          if (total < limit) {
            const slice = chunk.subarray(0, limit - total);
            chunks.push(slice);
            total += slice.length;
          }
          if (total >= limit) {
            res.destroy();
          }
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            location: typeof res.headers.location === 'string' ? res.headers.location : null,
            bodyText: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('close', () => {
          resolve({
            status: res.statusCode ?? 0,
            location: typeof res.headers.location === 'string' ? res.headers.location : null,
            bodyText: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('HTTP probe timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function runHttpProbe(cfg: ProbeConfig): Promise<ProbeResult> {
  const timeoutMs = Math.min(30_000, Math.max(500, cfg.timeoutMs));
  const started = Date.now();
  let currentUrl = cfg.target;
  const maxRedirects = 3;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    await validateProbeTarget(currentUrl, 'http', cfg.allowPrivateTargets);
    const res = await safeHttpGet(currentUrl, timeoutMs, cfg.allowPrivateTargets);

    if (res.status >= 300 && res.status < 400) {
      const loc = res.location;
      if (!loc) {
        return {
          status: 'down',
          latencyMs: Date.now() - started,
          statusCode: res.status,
          error: `Redirect ${res.status} tanpa header Location`,
        };
      }
      if (hop === maxRedirects) {
        return {
          status: 'down',
          latencyMs: Date.now() - started,
          statusCode: res.status,
          error: 'Terlalu banyak redirect (>3)',
        };
      }
      currentUrl = new URL(loc, currentUrl).toString();
      continue;
    }

    const bodyText = res.bodyText;

    const latencyMs = Date.now() - started;
    const expected = cfg.expectedStatus ?? '200-399';
    if (!matchesExpectedStatus(res.status, expected)) {
      return {
        status: 'down',
        latencyMs,
        statusCode: res.status,
        error: `HTTP status ${res.status} tidak sesuai ekspektasi (${expected})`,
      };
    }
    if (cfg.keyword && !bodyText.includes(cfg.keyword)) {
      return {
        status: 'down',
        latencyMs,
        statusCode: res.status,
        error: `Keyword "${cfg.keyword}" tidak ditemukan di respons`,
      };
    }
    return { status: 'up', latencyMs, statusCode: res.status, error: null };
  }

  return {
    status: 'down',
    latencyMs: Date.now() - started,
    statusCode: null,
    error: 'HTTP probe gagal',
  };
}

async function runTcpProbe(cfg: ProbeConfig): Promise<ProbeResult> {
  const timeoutMs = Math.min(30_000, Math.max(500, cfg.timeoutMs));
  const port = cfg.port ?? 80;
  const { resolvedIp } = await validateProbeTarget(cfg.target, 'tcp', cfg.allowPrivateTargets);
  const started = Date.now();

  return new Promise((resolve) => {
    const socket = net.createConnection({ host: resolvedIp, port });
    let settled = false;
    const done = (res: ProbeResult) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(res);
    };

    socket.setTimeout(timeoutMs);
    socket.on('connect', () => {
      done({ status: 'up', latencyMs: Date.now() - started, statusCode: null, error: null });
    });
    socket.on('timeout', () => {
      done({
        status: 'down',
        latencyMs: Date.now() - started,
        statusCode: null,
        error: `TCP timeout (${timeoutMs}ms)`,
      });
    });
    socket.on('error', (err) => {
      done({
        status: 'down',
        latencyMs: Date.now() - started,
        statusCode: null,
        error: err.message,
      });
    });
  });
}

async function runPingProbe(cfg: ProbeConfig): Promise<ProbeResult> {
  const timeoutMs = Math.min(30_000, Math.max(500, cfg.timeoutMs));
  const { resolvedIp } = await validateProbeTarget(cfg.target, 'ping', cfg.allowPrivateTargets);
  const started = Date.now();
  const isWin = process.platform === 'win32';
  const args = isWin
    ? ['-n', '1', '-w', String(timeoutMs), resolvedIp]
    : ['-c', '1', '-W', String(Math.max(1, Math.ceil(timeoutMs / 1000))), resolvedIp];

  return new Promise((resolve) => {
    const child = spawn('ping', args, { shell: false });
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += String(d);
    });
    child.on('error', (err) => {
      resolve({
        status: 'down',
        latencyMs: Date.now() - started,
        statusCode: null,
        error: err.message,
      });
    });
    child.on('close', (code) => {
      const latencyMs = Date.now() - started;
      if (code === 0) {
        resolve({ status: 'up', latencyMs, statusCode: null, error: null });
      } else {
        resolve({
          status: 'down',
          latencyMs,
          statusCode: null,
          error: stderr.trim() || `Ping gagal (exit ${code})`,
        });
      }
    });
  });
}

async function runSslProbe(cfg: ProbeConfig): Promise<ProbeResult> {
  const timeoutMs = Math.min(30_000, Math.max(500, cfg.timeoutMs));
  const port = cfg.port ?? 443;
  const { hostname, resolvedIp } = await validateProbeTarget(
    cfg.target,
    'ssl',
    cfg.allowPrivateTargets,
  );
  const started = Date.now();

  return new Promise((resolve) => {
    const socket = tls.connect({
      host: resolvedIp,
      port,
      servername: net.isIP(hostname) === 0 ? hostname : undefined,
      rejectUnauthorized: false,
      timeout: timeoutMs,
    });
    let settled = false;
    const done = (res: ProbeResult) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(res);
    };

    socket.on('secureConnect', () => {
      const latencyMs = Date.now() - started;
      const cert = socket.getPeerCertificate();
      if (!cert || !cert.valid_to) {
        return done({
          status: 'down',
          latencyMs,
          statusCode: null,
          error: 'Sertifikat SSL tidak ditemukan',
        });
      }
      const validTo = new Date(cert.valid_to);
      const daysRemaining = Math.floor((validTo.getTime() - Date.now()) / 86_400_000);
      const issuer =
        typeof cert.issuer?.O === 'string'
          ? cert.issuer.O
          : typeof cert.issuer?.CN === 'string'
            ? cert.issuer.CN
            : null;
      const authError = socket.authorized ? null : socket.authorizationError;

      if (daysRemaining < 0) {
        return done({
          status: 'down',
          latencyMs,
          statusCode: null,
          error: `Sertifikat SSL kedaluwarsa (${daysRemaining} hari)`,
          sslExpiryDate: validTo,
          sslIssuer: issuer,
          sslDaysRemaining: daysRemaining,
        });
      }

      if (authError) {
        return done({
          status: 'down',
          latencyMs,
          statusCode: null,
          error: `SSL chain error: ${String(authError)}`,
          sslExpiryDate: validTo,
          sslIssuer: issuer,
          sslDaysRemaining: daysRemaining,
        });
      }

      return done({
        status: 'up',
        latencyMs,
        statusCode: null,
        error: null,
        sslExpiryDate: validTo,
        sslIssuer: issuer,
        sslDaysRemaining: daysRemaining,
      });
    });

    socket.on('timeout', () => {
      done({
        status: 'down',
        latencyMs: Date.now() - started,
        statusCode: null,
        error: `SSL timeout (${timeoutMs}ms)`,
      });
    });
    socket.on('error', (err) => {
      done({
        status: 'down',
        latencyMs: Date.now() - started,
        statusCode: null,
        error: err.message,
      });
    });
  });
}

export async function runProbe(cfg: ProbeConfig): Promise<ProbeResult> {
  try {
    switch (cfg.type) {
      case 'http':
        return await runHttpProbe(cfg);
      case 'tcp':
        return await runTcpProbe(cfg);
      case 'ping':
        return await runPingProbe(cfg);
      case 'ssl':
        return await runSslProbe(cfg);
    }
  } catch (err) {
    return {
      status: 'down',
      latencyMs: 0,
      statusCode: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
