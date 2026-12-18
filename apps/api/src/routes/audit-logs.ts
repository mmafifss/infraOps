import type { FastifyInstance } from 'fastify';
import { count, desc } from '@infraops/db';
import type { Database } from '@infraops/db';
import { auditLog } from '@infraops/db';
import { PaginationQuerySchema } from '@infraops/shared';
import type { createAuthMiddleware } from '../plugins/auth.js';

export function registerAuditLogRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
) {
  app.get(
    '/api/v1/audit-logs',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Audit'],
        summary: 'Daftar audit log',
        querystring: PaginationQuerySchema,
      },
    },
    async (request) => {
      const { page, page_size } = PaginationQuerySchema.parse(request.query);
      const offset = (page - 1) * page_size;
      const [totalRow] = await db.select({ total: count() }).from(auditLog);
      const rows = await db
        .select()
        .from(auditLog)
        .orderBy(desc(auditLog.at))
        .limit(page_size)
        .offset(offset);

      return { data: rows, meta: { page, page_size, total: Number(totalRow?.total ?? 0) } };
    },
  );
}
