import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_NAME, parseEnv } from '@infraops/shared';

export function workerBootMessage(): string {
  return `${APP_NAME} worker ready`;
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const env = parseEnv();
  console.log(`${workerBootMessage()} (concurrency=${env.WORKER_CONCURRENCY})`);
}
