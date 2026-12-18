import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDb } from '@infraops/db';
import { APP_NAME, parseEnv } from '@infraops/shared';
import { startWorkerLoop } from './worker.js';

export function workerBootMessage(): string {
  return `${APP_NAME} worker ready`;
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const env = parseEnv();
  const { db, pool } = createDb(env.DATABASE_URL);
  console.log(`${workerBootMessage()} (concurrency=${env.WORKER_CONCURRENCY})`);

  const loop = await startWorkerLoop(db, env);

  const shutdown = async () => {
    loop.stop();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
