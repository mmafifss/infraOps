import { and, desc, eq, gte, lt, type Database } from '@infraops/db';
import { backupJobs, backupRuns } from '@infraops/db';
import { getPreviousCronOccurrence } from '@infraops/shared';
import { processAlertEvent } from '../engine/alert-engine.js';

export async function runBackupWatch(
  db: Database,
  secretKey: string,
  now = new Date(),
): Promise<{ timedOutRuns: number; missedJobs: number }> {
  // 1. Timeout running backup runs > 6 hours without finish (D3)
  const sixHoursAgo = new Date(now.getTime() - 6 * 3_600_000);
  const timedOut = await db
    .update(backupRuns)
    .set({
      status: 'failed',
      finishedAt: now,
      errorMessage: 'Timeout (>6 jam tanpa event finish)',
      reportedAt: now,
    })
    .where(and(eq(backupRuns.status, 'running'), lt(backupRuns.startedAt, sixHoursAgo)))
    .returning({ id: backupRuns.id, jobId: backupRuns.jobId });

  // 2. Check missed heartbeats for active backup jobs (D4)
  const activeJobs = await db.select().from(backupJobs).where(eq(backupJobs.isActive, true));
  let missedJobs = 0;

  for (const job of activeJobs) {
    let expectedAt: Date;
    try {
      expectedAt = getPreviousCronOccurrence(job.expectedScheduleCron, job.timezone, now);
    } catch {
      continue;
    }

    const graceDeadline = new Date(expectedAt.getTime() + job.graceMinutes * 60_000);
    if (now <= graceDeadline) {
      continue;
    }

    const successAfterExpected = await db
      .select({ id: backupRuns.id })
      .from(backupRuns)
      .where(
        and(
          eq(backupRuns.jobId, job.id),
          eq(backupRuns.status, 'success'),
          gte(backupRuns.reportedAt, expectedAt),
        ),
      )
      .limit(1);

    const isMissed = successAfterExpected.length === 0;
    if (isMissed) missedJobs++;

    await processAlertEvent(
      db,
      secretKey,
      {
        source: 'backup',
        sourceRefId: `backup_missed:${job.id}`,
        assetId: job.assetId,
        severity: 'critical',
        title: `Backup terlewat (missed heartbeat): ${job.jobName}`,
        detail: {
          expectedAt: expectedAt.toISOString(),
          graceMinutes: job.graceMinutes,
          timezone: job.timezone,
        },
        isProblem: isMissed,
      },
      now,
    );

    // Also alert if latest run failed (e.g. 0 byte or timeout)
    const [latestRun] = await db
      .select()
      .from(backupRuns)
      .where(eq(backupRuns.jobId, job.id))
      .orderBy(desc(backupRuns.reportedAt))
      .limit(1);

    if (latestRun) {
      await processAlertEvent(
        db,
        secretKey,
        {
          source: 'backup',
          sourceRefId: `backup_failed:${job.id}`,
          assetId: job.assetId,
          severity: 'critical',
          title: `Backup gagal: ${job.jobName}`,
          detail: { error: latestRun.errorMessage, runId: latestRun.id },
          isProblem: latestRun.status === 'failed',
        },
        now,
      );
    }
  }

  return { timedOutRuns: timedOut.length, missedJobs };
}
