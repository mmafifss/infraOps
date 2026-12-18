import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDb } from '@infraops/db';
import { parseEnv } from '@infraops/shared';
import { buildApp } from './app.js';
import { seedInitialAdminAndSettings } from './lib/auth.js';
import { startPostgresEventListener } from './lib/sse.js';

export { buildApp } from './app.js';

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const env = parseEnv();
  const { db, pool } = createDb(env.DATABASE_URL);
  await seedInitialAdminAndSettings(db, env);
  const { app, broker } = await buildApp({ db, env });
  const pgListener = await startPostgresEventListener(env.DATABASE_URL, broker).catch((err) => {
    console.warn('SSE Postgres listener gagal dimulai:', err);
    return null;
  });

  const shutdown = async () => {
    if (pgListener) await pgListener.close();
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  app.listen({ port: env.PORT, host: '0.0.0.0' }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
