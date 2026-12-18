import nodemailer from 'nodemailer';
import { z } from 'zod';

export const ChannelConfigSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('telegram'),
    botToken: z.string().min(1),
    chatId: z.string().min(1),
  }),
  z.object({
    type: z.literal('discord'),
    webhookUrl: z.string().url(),
  }),
  z.object({
    type: z.literal('webhook'),
    url: z.string().url(),
    secretHeader: z.string().optional(),
  }),
  z.object({
    type: z.literal('email'),
    host: z.string().min(1),
    port: z.number().int().min(1).max(65535).default(587),
    secure: z.boolean().default(false),
    user: z.string().optional(),
    pass: z.string().optional(),
    from: z.string().email(),
    to: z.string().min(1),
  }),
  z.object({
    type: z.literal('whatsapp_fonnte'),
    token: z.string().min(1),
    target: z.string().min(1),
  }),
]);

export type ChannelConfig = z.infer<typeof ChannelConfigSchema>;

export interface NotificationPayload {
  kind: 'firing' | 'reminder' | 'resolved' | 'test';
  severity: 'critical' | 'warning' | 'info';
  title: string;
  body: string;
  alertId?: string;
}

export interface SendOptions {
  fetchFn?: typeof fetch;
  retries?: number;
  baseDelayMs?: number;
}

function formatMessage(p: NotificationPayload): string {
  const prefix =
    p.kind === 'resolved'
      ? '[RESOLVED]'
      : p.kind === 'reminder'
        ? '[REMINDER]'
        : p.kind === 'test'
          ? '[TEST]'
          : `[${p.severity.toUpperCase()}]`;
  return `${prefix} ${p.title}\n${p.body}`;
}

async function sendOnce(
  config: ChannelConfig,
  payload: NotificationPayload,
  fetchFn: typeof fetch,
): Promise<void> {
  const text = formatMessage(payload);

  if (config.type === 'telegram') {
    const res = await fetchFn(
      `https://api.telegram.org/bot${config.botToken}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: config.chatId,
          text,
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) {
      throw new Error(`Telegram HTTP ${res.status}`);
    }
    return;
  }

  if (config.type === 'discord') {
    const res = await fetchFn(config.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`Discord HTTP ${res.status}`);
    }
    return;
  }

  if (config.type === 'webhook') {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.secretHeader) {
      headers['X-InfraOps-Secret'] = config.secretHeader;
    }
    const res = await fetchFn(config.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        event: payload.kind,
        severity: payload.severity,
        title: payload.title,
        body: payload.body,
        alertId: payload.alertId ?? null,
        sentAt: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`Webhook HTTP ${res.status}`);
    }
    return;
  }

  if (config.type === 'email') {
    const transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      auth: config.user ? { user: config.user, pass: config.pass ?? '' } : undefined,
    });
    await transporter.sendMail({
      from: config.from,
      to: config.to,
      subject: `[InfraOps] ${payload.title}`,
      text,
    });
    return;
  }

  if (config.type === 'whatsapp_fonnte') {
    const res = await fetchFn('https://api.fonnte.com/send', {
      method: 'POST',
      headers: {
        Authorization: config.token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ target: config.target, message: text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`Fonnte HTTP ${res.status}`);
    }
  }
}

export async function dispatchNotification(
  config: ChannelConfig,
  payload: NotificationPayload,
  opts: SendOptions = {},
): Promise<void> {
  const fetchFn = opts.fetchFn ?? fetch;
  const maxAttempts = opts.retries ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 300;

  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await sendOnce(config, payload, fetchFn);
      return;
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** (attempt - 1)));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
