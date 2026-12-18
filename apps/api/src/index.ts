import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Fastify from 'fastify';
import { APP_NAME, parseEnv } from '@infraops/shared';

export function buildApp() {
  const app = Fastify({ logger: false });

  app.get('/healthz', async () => {
    return { status: 'ok', app: APP_NAME };
  });

  return app;
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const env = parseEnv();
  const app = buildApp();
  app.listen({ port: env.PORT, host: '0.0.0.0' }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
