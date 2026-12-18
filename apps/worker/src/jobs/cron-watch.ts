import { and, desc, eq, gte, lt, type Database } from '@infraops/db';
import { actionItems, cronMonitors, cronRuns } from '@infraops/db';
import { getPreviousCronOccurrence } from '@infraops/shared';
import { processAlertEvent } from '../engine/alert-engine.js';

export async function runCronWatch(
  db: Database,
  secretKey: string,
  now = new Date(),
): Promise<{ timedOut: number; missed: number }> {
  const active = await db.select().from(cronMonitors).where(eq(cronMonitors.isActive, true));
  let timedOut = 0;
  let missed = 0;

  for (const cm of active) {
    const maxCutoff = new Date(now.getTime() - cm.maxDurationSeconds * 1000);
    const stale = await db
      .update(cronRuns)
      .set({
        status: 'failed',
        finishedAt: now,
        outputTail: 'Timeout melewati max_duration_seconds',
        reportedAt: now,
      })
      .where(
        and(
          eq(cronRuns.monitorId, cm.id),
          eq(cronRuns.status, 'running'),
          lt(cronRuns.startedAt, maxCutoff),
        ),
      )
      .returning({ id: cronRuns.id });
    timedOut += stale.length;

    let expectedAt: Date;
    try {
      expectedAt = getPreviousCronOccurrence(cm.scheduleCron, cm.timezone, now);
    } catch {
      continue;
    }

    const deadline = new Date(expectedAt.getTime() + cm.graceMinutes * 60_000);
    if (now > deadline) {
      const okRuns = await db
        .select({ id: cronRuns.id })
        .from(cronRuns)
        .where(
          and(
            eq(cronRuns.monitorId, cm.id),
            eq(cronRuns.status, 'success'),
            gte(cronRuns.reportedAt, expectedAt),
          ),
        )
        .limit(1);
      const isMissed = okRuns.length === 0;
      if (isMissed) missed++;

      await processAlertEvent(
        db,
        secretKey,
        {
          source: 'cron',
          sourceRefId: `cron_missed:${cm.id}`,
          assetId: cm.assetId,
          severity: 'critical',
          title: `Cron terlewat: ${cm.name}`,
          detail: { expectedAt: expectedAt.toISOString(), graceMinutes: cm.graceMinutes },
          isProblem: isMissed,
        },
        now,
      );
    }

    const [latest] = await db
      .select()
      .from(cronRuns)
      .where(eq(cronRuns.monitorId, cm.id))
      .orderBy(desc(cronRuns.reportedAt))
      .limit(1);

    if (latest) {
      await processAlertEvent(
        db,
        secretKey,
        {
          source: 'cron',
          sourceRefId: `cron_failed:${cm.id}`,
          assetId: cm.assetId,
          severity: 'critical',
          title: `Cron gagal (exit ${latest.exitCode ?? '?'}): ${cm.name}`,
          detail: { outputTail: latest.outputTail },
          isProblem: latest.status === 'failed',
        },
        now,
      );
    }
  }

  return { timedOut, missed };
}

export async function runActionItemReminders(
  db: Database,
  secretKey: string,
  now = new Date(),
): Promise<number> {
  const threeDaysAhead = new Date(now.getTime() + 3 * 86_400_000);
  const items = await db
    .select()
    .from(actionItems)
    .where(and(lt(actionItems.dueDate, threeDaysAhead)));

  let count = 0;
  for (const item of items) {
    const isDone = item.status === 'done' || item.status === 'wont_do';
    const overdue = item.dueDate <= now;
    await processAlertEvent(
      db,
      secretKey,
      {
        source: 'action_item',
        sourceRefId: `action_item:${item.id}`,
        severity: overdue ? 'critical' : 'warning',
        title: overdue
          ? `Action Item lewat tenggat: ${item.title}`
          : `Action Item jatuh tempo <=3 hari: ${item.title}`,
        detail: { dueDate: item.dueDate.toISOString(), ownerId: item.ownerId },
        isProblem: !isDone,
      },
      now,
    );
    if (!isDone) count++;
  }
  return count;
}
