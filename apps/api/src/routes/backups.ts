import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, desc, eq, gte, type Database } from '@infraops/db';
import { backupJobs, backupRuns, restoreTests } from '@infraops/db';
import { computeBackupHealthScore, getPreviousCronOccurrence, isValidCronExpression } from '@infraops/shared';
import { audit } from '../lib/audit.js';
import { AppError } from '../lib/errors.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const BackupWebhookSchema = z.object({
  event: z.enum(['start', 'finish']),
  status: z.enum(['success', 'failed']).optional(),
  file_size_bytes: z.number().int().min(0).nullable().optional(),
  duration_seconds: z.number().int().min(0).nullable().optional(),
  checksum: z.string().max(256).nullable().optional(),
  error_message: z.string().max(4000).nullable().optional(),
  started_at: z.string().datetime().optional(),
});

const CreateBackupJobSchema = z
  .object({
    assetId: z.string().uuid().nullable().optional(),
    jobName: z.string().trim().min(1).max(160),
    expectedScheduleCron: z.string().trim().min(1),
    timezone: z.string().trim().default('Asia/Jakarta'),
    graceMinutes: z.number().int().min(1).max(1440).default(60),
    minSizeBytes: z.number().int().min(0).nullable().optional(),
    maxSizeBytes: z.number().int().min(0).nullable().optional(),
    sizeDeviationPct: z.number().int().min(1).max(1000).default(50),
    retentionNote: z.string().max(500).nullable().optional(),
    isActive: z.boolean().default(true),
  })
  .refine((d) => isValidCronExpression(d.expectedScheduleCron, d.timezone), {
    message: 'Ekspresi cron atau timezone tidak valid',
    path: ['expectedScheduleCron'],
  });

const CreateRestoreTestSchema = z.object({
  testedAt: z.string().datetime().optional(),
  result: z.enum(['ok', 'failed']),
  durationSeconds: z.number().int().min(0).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
});

const IdParamSchema = z.object({ id: z.string().uuid() });

export function registerBackupRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
) {
  app.post(
    '/api/v1/webhooks/backup',
    {
      preHandler: [auth.requireScope('backup_webhook')],
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      schema: {
        tags: ['Backups'],
        summary: 'Webhook status backup (Bearer token scope backup_webhook)',
        body: BackupWebhookSchema,
      },
    },
    async (request, reply) => {
      const jobId = request.auth?.token?.backupJobId;
      if (!jobId) {
        throw new AppError(400, 'TOKEN_NO_JOB', 'Token webhook tidak terikat ke backup_job_id');
      }

      const body = BackupWebhookSchema.parse(request.body);
      const now = new Date();

      if (body.event === 'start') {
        const [created] = await db
          .insert(backupRuns)
          .values({
            jobId,
            status: 'running',
            startedAt: body.started_at ? new Date(body.started_at) : now,
            reportedAt: now,
          })
          .returning();
        return reply.status(201).send({ data: created });
      }

      // event === 'finish'
      const zeroByte = body.file_size_bytes === 0;
      const finalStatus = zeroByte ? 'failed' : (body.status ?? 'success');
      const finalError = zeroByte
        ? 'Ukuran backup 0 byte (otomatis failed)'
        : (body.error_message ?? null);

      const [openRun] = await db
        .select()
        .from(backupRuns)
        .where(and(eq(backupRuns.jobId, jobId), eq(backupRuns.status, 'running')))
        .orderBy(desc(backupRuns.startedAt))
        .limit(1);

      if (openRun) {
        const duration =
          body.duration_seconds ??
          Math.max(0, Math.round((now.getTime() - openRun.startedAt.getTime()) / 1000));
        const [updated] = await db
          .update(backupRuns)
          .set({
            status: finalStatus,
            finishedAt: now,
            fileSizeBytes: body.file_size_bytes ?? null,
            durationSeconds: duration,
            checksum: body.checksum ?? null,
            errorMessage: finalError,
            reportedAt: now,
          })
          .where(eq(backupRuns.id, openRun.id))
          .returning();
        return { data: updated };
      }

      const startedAt = body.started_at ? new Date(body.started_at) : now;
      const [created] = await db
        .insert(backupRuns)
        .values({
          jobId,
          status: finalStatus,
          startedAt,
          finishedAt: now,
          fileSizeBytes: body.file_size_bytes ?? null,
          durationSeconds: body.duration_seconds ?? 0,
          checksum: body.checksum ?? null,
          errorMessage: finalError,
          reportedAt: now,
        })
        .returning();

      return reply.status(201).send({ data: created });
    },
  );

  app.get(
    '/api/v1/backup-jobs',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Backups'],
        summary: 'Daftar backup jobs beserta Backup Health Score & skor global',
      },
    },
    async (request) => {
      const assetId = (request.query as { asset_id?: string }).asset_id;
      const jobs = assetId
        ? await db.select().from(backupJobs).where(eq(backupJobs.assetId, assetId)).orderBy(desc(backupJobs.createdAt))
        : await db.select().from(backupJobs).orderBy(desc(backupJobs.createdAt));

      const now = new Date();
      const ninetyDaysAgo = new Date(now.getTime() - 90 * 86_400_000);

      const enriched = await Promise.all(
        jobs.map(async (job) => {
          const runs = await db
            .select()
            .from(backupRuns)
            .where(eq(backupRuns.jobId, job.id))
            .orderBy(desc(backupRuns.reportedAt))
            .limit(10);

          const latestRun = runs[0] ?? null;
          const successRuns = runs.filter((r) => r.status === 'success').slice(0, 7);
          const avgSize =
            successRuns.length > 1
              ? successRuns
                  .slice(1)
                  .reduce((acc, r) => acc + (r.fileSizeBytes ?? 0), 0) /
                Math.max(1, successRuns.slice(1).length)
              : null;
          const avgDur =
            successRuns.length > 1
              ? successRuns
                  .slice(1)
                  .reduce((acc, r) => acc + (r.durationSeconds ?? 0), 0) /
                Math.max(1, successRuns.slice(1).length)
              : null;

          const recentRestore = await db
            .select({ id: restoreTests.id })
            .from(restoreTests)
            .where(
              and(
                eq(restoreTests.jobId, job.id),
                eq(restoreTests.result, 'ok'),
                gte(restoreTests.testedAt, ninetyDaysAgo),
              ),
            )
            .limit(1);

          let missed = false;
          try {
            const expected = getPreviousCronOccurrence(job.expectedScheduleCron, job.timezone, now);
            const deadline = new Date(expected.getTime() + job.graceMinutes * 60_000);
            if (now > deadline) {
              const hasSuccessAfter = runs.some(
                (r) => r.status === 'success' && r.reportedAt >= expected,
              );
              if (!hasSuccessAfter) missed = true;
            }
          } catch {
            missed = false;
          }

          const health = computeBackupHealthScore({
            missed,
            latestStatus: latestRun?.status ?? null,
            fileSizeBytes: latestRun?.fileSizeBytes ?? null,
            durationSeconds: latestRun?.durationSeconds ?? null,
            minSizeBytes: job.minSizeBytes,
            maxSizeBytes: job.maxSizeBytes,
            sizeDeviationPct: job.sizeDeviationPct,
            avgLast7SizeBytes: avgSize,
            avgLast7DurationSeconds: avgDur,
            hasRecentOkRestoreTest: recentRestore.length > 0,
          });

          return {
            ...job,
            latestRun,
            recentRuns: runs.slice(0, 7),
            healthScore: health.score,
            anomalies: health.anomalies,
          };
        }),
      );

      const activeScores = enriched.filter((j) => j.isActive).map((j) => j.healthScore);
      const globalScore =
        activeScores.length > 0
          ? Math.round(activeScores.reduce((a, b) => a + b, 0) / activeScores.length)
          : 100;

      return { data: enriched, meta: { globalScore } };
    },
  );

  app.post(
    '/api/v1/backup-jobs',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Backups'],
        summary: 'Buat backup job baru',
        body: CreateBackupJobSchema,
      },
    },
    async (request, reply) => {
      const body = CreateBackupJobSchema.parse(request.body);
      const [created] = await db
        .insert(backupJobs)
        .values({
          assetId: body.assetId ?? null,
          jobName: body.jobName,
          expectedScheduleCron: body.expectedScheduleCron,
          timezone: body.timezone,
          graceMinutes: body.graceMinutes,
          minSizeBytes: body.minSizeBytes ?? null,
          maxSizeBytes: body.maxSizeBytes ?? null,
          sizeDeviationPct: body.sizeDeviationPct,
          retentionNote: body.retentionNote ?? null,
          isActive: body.isActive,
        })
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'backup_job.create',
        entityType: 'backup_job',
        entityId: created?.id,
        diff: { jobName: body.jobName, cron: body.expectedScheduleCron },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );

  app.delete(
    '/api/v1/backup-jobs/:id',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Backups'],
        summary: 'Hapus backup job (admin)',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      await db.delete(backupJobs).where(eq(backupJobs.id, id));
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'backup_job.delete',
        entityType: 'backup_job',
        entityId: id,
        ip: request.ip,
      });
      return { ok: true };
    },
  );

  app.get(
    '/api/v1/backup-jobs/:id/runs',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Backups'],
        summary: 'Riwayat run backup job',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const rows = await db
        .select()
        .from(backupRuns)
        .where(eq(backupRuns.jobId, id))
        .orderBy(desc(backupRuns.reportedAt))
        .limit(50);
      return { data: rows };
    },
  );

  app.get(
    '/api/v1/backup-jobs/:id/restore-tests',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Backups'],
        summary: 'Riwayat uji restore backup job',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const rows = await db
        .select()
        .from(restoreTests)
        .where(eq(restoreTests.jobId, id))
        .orderBy(desc(restoreTests.testedAt))
        .limit(30);
      return { data: rows };
    },
  );

  app.post(
    '/api/v1/backup-jobs/:id/restore-tests',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Backups'],
        summary: 'Catat hasil uji restore berkala',
        params: IdParamSchema,
        body: CreateRestoreTestSchema,
      },
    },
    async (request, reply) => {
      const { id } = IdParamSchema.parse(request.params);
      const body = CreateRestoreTestSchema.parse(request.body);
      const [job] = await db.select({ id: backupJobs.id }).from(backupJobs).where(eq(backupJobs.id, id)).limit(1);
      if (!job) {
        throw new AppError(404, 'NOT_FOUND', 'Backup job tidak ditemukan');
      }

      const [created] = await db
        .insert(restoreTests)
        .values({
          jobId: id,
          testedAt: body.testedAt ? new Date(body.testedAt) : new Date(),
          testedBy: request.auth?.user?.id ?? null,
          result: body.result,
          durationSeconds: body.durationSeconds ?? null,
          notes: body.notes ?? null,
        })
        .returning();

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'restore_test.create',
        entityType: 'restore_test',
        entityId: created?.id,
        diff: { jobId: id, result: body.result },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );
}
