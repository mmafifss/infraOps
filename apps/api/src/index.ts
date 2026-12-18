import Fastify from 'fastify';
import { APP_NAME } from '@infraops/shared';

export function buildApp() {
  const app = Fastify({ logger: false });

  app.get('/healthz', async () => {
    return { status: 'ok', app: APP_NAME };
  });

  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const app = buildApp();
  const port = Number(process.env.PORT ?? 3000);
  app.listen({ port, host: '0.0.0.0' }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
