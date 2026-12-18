import type { FastifyInstance, FastifyReply } from 'fastify';
import { createPgClient } from '@infraops/db';
import type { createAuthMiddleware } from '../plugins/auth.js';

export interface SseBroker {
  publish(event: string, data: unknown): void;
  clientCount(): number;
}

export function createSseBroker(): SseBroker {
  const clients = new Set<FastifyReply>();

  return {
    publish(event: string, data: unknown) {
      const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
      for (const reply of clients) {
        try {
          reply.raw.write(payload);
        } catch {
          clients.delete(reply);
        }
      }
    },
    clientCount() {
      return clients.size;
    },
    // Internal helper attached below
    _clients: clients,
  } as SseBroker & { _clients: Set<FastifyReply> };
}

export function registerSseRoutes(
  app: FastifyInstance,
  auth: ReturnType<typeof createAuthMiddleware>,
  broker: SseBroker,
) {
  const clients = (broker as SseBroker & { _clients: Set<FastifyReply> })._clients;

  app.get(
    '/api/v1/stream',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Realtime'],
        summary: 'Server-Sent Events stream untuk pembaruan status real-time',
      },
    },
    async (request, reply) => {
      reply.hijack();
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      reply.raw.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
      clients.add(reply);

      const keepAlive = setInterval(() => {
        try {
          reply.raw.write(`: ping\n\n`);
        } catch {
          clearInterval(keepAlive);
          clients.delete(reply);
        }
      }, 25_000);

      request.raw.on('close', () => {
        clearInterval(keepAlive);
        clients.delete(reply);
      });
    },
  );
}

export async function startPostgresEventListener(
  connectionString: string,
  broker: SseBroker,
): Promise<{ close: () => Promise<void> }> {
  const client = createPgClient(connectionString);
  await client.connect();
  await client.query('LISTEN infraops_events');
  client.on('notification', (msg) => {
    if (msg.channel !== 'infraops_events' || !msg.payload) return;
    try {
      const parsed = JSON.parse(msg.payload) as { event?: string; data?: unknown };
      if (parsed.event) {
        broker.publish(parsed.event, parsed.data ?? {});
      }
    } catch {
      // ignore malformed notification payload
    }
  });
  return {
    close: () => client.end().catch(() => undefined),
  };
}
