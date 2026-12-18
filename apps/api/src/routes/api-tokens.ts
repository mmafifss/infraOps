import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { desc, eq } from '@infraops/db';
import type { Database } from '@infraops/db';
import { apiTokens } from '@infraops/db';
import { generateRandomToken, sha256Hex } from '@infraops/shared';
import { audit } from '../lib/audit.js';
import { AppError } from '../lib/errors.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const CreateTokenSchema = z.object({
  name: z.string().trim().min(1).max(120),
  scope: z.enum(['agent', 'backup_webhook', 'log_ingest', 'api', 'cron', 'metrics']),
  assetId: z.string().uuid().nullable().optional(),
  backupJobId: z.string().uuid().nullable().optional(),
});

const IdParamSchema = z.object({ id: z.string().uuid() });

export function registerApiTokenRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
) {
  app.get(
    '/api/v1/api-tokens',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['API Tokens'],
        summary: 'Daftar API token (tanpa hash/rahasia)',
      },
    },
    async () => {
      const rows = await db
        .select({
          id: apiTokens.id,
          name: apiTokens.name,
          scope: apiTokens.scope,
          assetId: apiTokens.assetId,
          backupJobId: apiTokens.backupJobId,
          lastUsedAt: apiTokens.lastUsedAt,
          revokedAt: apiTokens.revokedAt,
          createdBy: apiTokens.createdBy,
          createdAt: apiTokens.createdAt,
        })
        .from(apiTokens)
        .orderBy(desc(apiTokens.createdAt));

      return { data: rows };
    },
  );

  app.post(
    '/api/v1/api-tokens',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['API Tokens'],
        summary: 'Buat API token baru (raw token hanya tampil sekali)',
        body: CreateTokenSchema,
      },
    },
    async (request, reply) => {
      const body = CreateTokenSchema.parse(request.body);
      // Format per spec D3: ioh_<scope>_<32 byte base64url>
      const rawToken = `ioh_${body.scope}_${generateRandomToken(32)}`;
      const tokenHash = sha256Hex(rawToken);

      const [created] = await db
        .insert(apiTokens)
        .values({
          name: body.name,
          tokenHash,
          scope: body.scope,
          assetId: body.assetId ?? null,
          backupJobId: body.backupJobId ?? null,
          createdBy: request.auth?.user?.id ?? null,
        })
        .returning({
          id: apiTokens.id,
          name: apiTokens.name,
          scope: apiTokens.scope,
          assetId: apiTokens.assetId,
          backupJobId: apiTokens.backupJobId,
          createdAt: apiTokens.createdAt,
        });

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'api_token.create',
        entityType: 'api_token',
        entityId: created?.id,
        diff: { name: body.name, scope: body.scope },
        ip: request.ip,
      });

      return reply.status(201).send({
        data: {
          ...created,
          token: rawToken,
        },
      });
    },
  );

  app.post(
    '/api/v1/api-tokens/:id/revoke',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['API Tokens'],
        summary: 'Cabut (revoke) API token',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [existing] = await db
        .select({ id: apiTokens.id, revokedAt: apiTokens.revokedAt })
        .from(apiTokens)
        .where(eq(apiTokens.id, id))
        .limit(1);

      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'API token tidak ditemukan');
      }

      const [updated] = await db
        .update(apiTokens)
        .set({ revokedAt: new Date(), updatedAt: new Date() })
        .where(eq(apiTokens.id, id))
        .returning({
          id: apiTokens.id,
          name: apiTokens.name,
          revokedAt: apiTokens.revokedAt,
        });

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'api_token.revoke',
        entityType: 'api_token',
        entityId: id,
        ip: request.ip,
      });

      return { data: updated };
    },
  );
}
