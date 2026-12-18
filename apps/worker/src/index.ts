import { APP_NAME } from '@infraops/shared';

export function workerBootMessage(): string {
  return `${APP_NAME} worker ready`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(workerBootMessage());
}
