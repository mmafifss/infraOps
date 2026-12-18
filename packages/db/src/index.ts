import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema/index.js';

export * from './schema/index.js';
export * from './partitions.js';
export { migrate } from 'drizzle-orm/node-postgres/migrator';
export {
  eq,
  and,
  or,
  ilike,
  desc,
  asc,
  sql,
  count,
  inArray,
  isNull,
  isNotNull,
  lt,
  lte,
  gt,
  gte,
  ne,
} from 'drizzle-orm';

export function createDb(connectionString: string) {
  const pool = new pg.Pool({ connectionString });
  const db = drizzle(pool, { schema });
  return { db, pool };
}

export function createPgClient(connectionString: string) {
  return new pg.Client({ connectionString });
}

export type Database = ReturnType<typeof createDb>['db'];
export type DbPool = pg.Pool;
