import net from 'node:net';

export type ParsedLogSource = 'nginx' | 'apache' | 'ssh' | 'firewall' | 'syslog' | 'other';
export type ParsedLogEventType = 'http_5xx' | 'http_4xx_burst' | 'brute_force' | 'port_scan' | 'other';

export interface ParsedLogLine {
  source: ParsedLogSource;
  level: string;
  eventType: ParsedLogEventType;
  sourceIp: string | null;
  destPort: number | null;
  statusCode: number | null;
  message: string;
}

const MAX_MSG_BYTES = 2048;

function truncateMsg(msg: string): string {
  return msg.length > MAX_MSG_BYTES ? msg.slice(0, MAX_MSG_BYTES) : msg;
}

function validIp(ip: string | undefined): string | null {
  if (!ip) return null;
  return net.isIP(ip) !== 0 ? ip : null;
}

export function parseRawLogLine(rawLine: string): ParsedLogLine {
  const message = truncateMsg(rawLine.trim());

  // 1. sshd auth log (Failed/Accepted password or Invalid user)
  if (/\bsshd(?:\[\d+\])?:/i.test(message)) {
    const failedMatch = message.match(
      /(?:Failed password|Invalid user|authentication failure).*?\bfrom\s+([0-9a-fA-F:.]+)/i,
    );
    if (failedMatch) {
      return {
        source: 'ssh',
        level: 'warn',
        eventType: 'brute_force',
        sourceIp: validIp(failedMatch[1]),
        destPort: 22,
        statusCode: null,
        message,
      };
    }
    const acceptedMatch = message.match(/Accepted\s+\S+\s+for\s+\S+\s+from\s+([0-9a-fA-F:.]+)/i);
    return {
      source: 'ssh',
      level: 'info',
      eventType: 'other',
      sourceIp: validIp(acceptedMatch?.[1]),
      destPort: 22,
      statusCode: null,
      message,
    };
  }

  // 2. UFW / iptables kernel log
  if (/(?:\[UFW\b|IN=.*OUT=.*SRC=)/i.test(message)) {
    const srcMatch = message.match(/\bSRC=([0-9a-fA-F:.]+)/);
    const dptMatch = message.match(/\bDPT=(\d+)/);
    const destPort = dptMatch ? Number(dptMatch[1]) : null;
    const isBlocked = /\[UFW BLOCK\]/i.test(message);
    return {
      source: 'firewall',
      level: isBlocked ? 'warn' : 'info',
      eventType: isBlocked ? 'port_scan' : 'other',
      sourceIp: validIp(srcMatch?.[1]),
      destPort: destPort && destPort >= 1 && destPort <= 65535 ? destPort : null,
      statusCode: null,
      message,
    };
  }

  // 3. Nginx / Apache combined log: <ip> - <user> [date] "METHOD /path HTTP/1.1" <status> <bytes>
  const httpMatch = message.match(
    /^([0-9a-fA-F:.]+)\s+\S+\s+\S+\s+\[[^\]]+\]\s+"[A-Z]+\s+[^"]+"\s+(\d{3})\s+/,
  );
  if (httpMatch) {
    const sourceIp = validIp(httpMatch[1]);
    const statusCode = Number(httpMatch[2]);
    const is5xx = statusCode >= 500 && statusCode <= 599;
    const is4xx = statusCode >= 400 && statusCode <= 499;
    return {
      source: 'nginx',
      level: is5xx ? 'error' : is4xx ? 'warn' : 'info',
      eventType: is5xx ? 'http_5xx' : is4xx ? 'http_4xx_burst' : 'other',
      sourceIp,
      destPort: 80,
      statusCode,
      message,
    };
  }

  return {
    source: 'other',
    level: 'info',
    eventType: 'other',
    sourceIp: null,
    destPort: null,
    statusCode: null,
    message,
  };
}
