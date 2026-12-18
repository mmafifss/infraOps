import { describe, expect, it, vi } from 'vitest';
import { dispatchNotification } from './notifier.js';

describe('dispatchNotification', () => {
  it('sends telegram notification and retries on transient failure', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('err', { status: 500 }))
      .mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }));

    await dispatchNotification(
      { type: 'telegram', botToken: '123:abc', chatId: '-1001' },
      { kind: 'firing', severity: 'critical', title: 'Server Down', body: 'Timeout' },
      { fetchFn: fetchMock, retries: 3, baseDelayMs: 5 },
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('sends discord and webhook payloads', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    await dispatchNotification(
      { type: 'discord', webhookUrl: 'https://discord.com/api/webhooks/1/2' },
      { kind: 'resolved', severity: 'info', title: 'Recovered', body: 'Back up' },
      { fetchFn: fetchMock, retries: 1, baseDelayMs: 1 },
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends WhatsApp Fonnte payload (T-405)', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('{"status":true}', { status: 200 }));
    await dispatchNotification(
      { type: 'whatsapp_fonnte', token: 'fonnte-tok', target: '628123456789' },
      { kind: 'firing', severity: 'critical', title: 'Alert WA', body: 'Server down' },
      { fetchFn: fetchMock, retries: 1, baseDelayMs: 1 },
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
