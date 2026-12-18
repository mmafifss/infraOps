import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema/index.js';

export * from './schema/index.js';
export { eq, and, or, ilike, desc, asc, sql, inArray, isNull, isNotNull, lt, lte, gt, gte, ne } from 'drizzle-orm';

export function createDb(connectionString: string) {
  const pool = new pg.Pool({ connectionString });
  const db = drizzle(pool, { schema });
  return { db, pool };
}

export type Database = ReturnType<typeof createDb>['db'];
