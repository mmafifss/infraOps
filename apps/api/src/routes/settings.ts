import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '@infraops/db';
import { settings } from '@infraops/db';
import { audit } from '../lib/audit.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const UpdateSettingsSchema = z.object({
  timezone: z.string().min(1).max(64).optional(),
  retention_days: z.number().int().min(7).max(90).optional(),
  failure_threshold_default: z.number().int().min(1).max(20).optional(),
  base_url: z.string().url().optional(),
  heartbeat_url: z.union([z.string().url(), z.literal('')]).optional(),
  allow_private_targets: z.boolean().optional(),
});

export function registerSettingsRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
) {
  app.get(
    '/api/v1/settings',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Settings'],
        summary: 'Ambil konfigurasi sistem',
      },
    },
    async () => {
      const rows = await db.select().from(settings);
      const map: Record<string, unknown> = {};
      for (const row of rows) {
        map[row.key] = row.value;
      }
      return { data: map };
    },
  );

  app.put(
    '/api/v1/settings',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Settings'],
        summary: 'Perbarui konfigurasi sistem (admin)',
        body: UpdateSettingsSchema,
      },
    },
    async (request) => {
      const body = UpdateSettingsSchema.parse(request.body);
      const now = new Date();
      const entries = Object.entries(body).filter(([, v]) => v !== undefined);

      for (const [key, value] of entries) {
        await db
          .insert(settings)
          .values({ key, value, updatedAt: now })
          .onConflictDoUpdate({
            target: settings.key,
            set: { value, updatedAt: now },
          });
      }

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'settings.update',
        entityType: 'settings',
        entityId: 'global',
        diff: body,
        ip: request.ip,
      });

      const rows = await db.select().from(settings);
      const map: Record<string, unknown> = {};
      for (const row of rows) {
        map[row.key] = row.value;
      }
      return { data: map };
    },
  );
}
