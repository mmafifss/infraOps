import { asc, eq, type Database } from '@infraops/db';
import {
  alerts,
  escalationPolicies,
  escalationSteps,
  notificationChannels,
  notificationLog,
  oncallOverrides,
  oncallParticipants,
  oncallSchedules,
  userNotificationPrefs,
} from '@infraops/db';
import {
  ChannelConfigSchema,
  decryptSecret,
  dispatchNotification,
  whoIsOnCall,
} from '@infraops/shared';
import { processAlertEvent } from '../engine/alert-engine.js';

export async function runEscalationWatch(
  db: Database,
  secretKey: string,
  now = new Date(),
  sendFn = dispatchNotification,
): Promise<number> {
  const firingAlerts = await db.select().from(alerts).where(eq(alerts.state, 'firing'));
  const [defaultPolicy] = await db
    .select()
    .from(escalationPolicies)
    .where(eq(escalationPolicies.isDefault, true))
    .limit(1);

  let escalated = 0;

  for (const alert of firingAlerts) {
    const policyId = alert.escalationPolicyId ?? defaultPolicy?.id;
    if (!policyId) continue;

    const steps = await db
      .select()
      .from(escalationSteps)
      .where(eq(escalationSteps.policyId, policyId))
      .orderBy(asc(escalationSteps.stepOrder));

    const nextStepIndex = alert.escalationStep;
    const step = steps[nextStepIndex];
    if (!step) continue;

    const refTime = alert.nextEscalationAt ?? new Date(alert.firstFiredAt.getTime() + step.delayMinutes * 60_000);
    if (now < refTime) continue;

    let notified = false;
    if (step.targetType === 'channel') {
      const [ch] = await db
        .select()
        .from(notificationChannels)
        .where(eq(notificationChannels.id, step.targetId))
        .limit(1);
      if (ch) {
        try {
          const cfg = ChannelConfigSchema.parse(JSON.parse(decryptSecret(ch.configEnc, secretKey)));
          await sendFn(cfg, {
            kind: 'reminder',
            severity: alert.severity,
            title: `[ESKALASI Step ${nextStepIndex + 1}] ${alert.title}`,
            body: `Belum di-ack. Dieskalasi ke ${ch.name}.`,
            alertId: alert.id,
          });
          await db.insert(notificationLog).values({
            alertId: alert.id,
            channelId: ch.id,
            kind: 'reminder',
            status: 'sent',
            escalationStep: nextStepIndex + 1,
          });
          notified = true;
        } catch {
          notified = false;
        }
      }
    } else if (step.targetType === 'schedule') {
      const [sched] = await db
        .select()
        .from(oncallSchedules)
        .where(eq(oncallSchedules.id, step.targetId))
        .limit(1);
      if (sched) {
        const parts = await db
          .select()
          .from(oncallParticipants)
          .where(eq(oncallParticipants.scheduleId, sched.id));
        const overrides = await db
          .select()
          .from(oncallOverrides)
          .where(eq(oncallOverrides.scheduleId, sched.id));

        const oncallUserId = whoIsOnCall(
          {
            rotationType: sched.rotationType,
            handoffTime: sched.handoffTime,
            timezone: sched.timezone,
            participants: parts,
            overrides,
          },
          now,
        );

        if (!oncallUserId) {
          await processAlertEvent(
            db,
            secretKey,
            {
              source: 'oncall_gap',
              sourceRefId: `oncall_gap:${sched.id}`,
              severity: 'warning',
              title: `Tidak ada petugas on-call di jadwal ${sched.name}`,
              detail: { scheduleId: sched.id },
              isProblem: true,
            },
            now,
            sendFn,
          );
        } else {
          const [prefs] = await db
            .select()
            .from(userNotificationPrefs)
            .where(eq(userNotificationPrefs.userId, oncallUserId))
            .limit(1);

          if (prefs?.telegramChatIdEnc) {
            const [tgCh] = await db
              .select()
              .from(notificationChannels)
              .where(eq(notificationChannels.type, 'telegram'))
              .limit(1);
            if (tgCh) {
              try {
                const cfg = ChannelConfigSchema.parse(
                  JSON.parse(decryptSecret(tgCh.configEnc, secretKey)),
                );
                if (cfg.type === 'telegram') {
                  const personalChatId = decryptSecret(prefs.telegramChatIdEnc, secretKey);
                  await sendFn(
                    { type: 'telegram', botToken: cfg.botToken, chatId: personalChatId },
                    {
                      alertId: alert.id,
                      kind: 'firing',
                      severity: alert.severity,
                      title: `[Eskalasi On-Call Step ${nextStepIndex + 1}] ${alert.title}`,
                      body: `Anda sedang on-call pada jadwal ${sched.name}.`,
                    },
                  );
                  await db.insert(notificationLog).values({
                    alertId: alert.id,
                    channelId: tgCh.id,
                    kind: 'firing',
                    status: 'sent',
                    escalationStep: nextStepIndex + 1,
                  });
                  notified = true;
                }
              } catch (err) {
                await db.insert(notificationLog).values({
                  alertId: alert.id,
                  channelId: tgCh.id,
                  kind: 'firing',
                  status: 'failed',
                  escalationStep: nextStepIndex + 1,
                  error: err instanceof Error ? err.message : String(err),
                });
              }
            }
          }

          if (!notified && prefs?.emailOverride) {
            const [emailCh] = await db
              .select()
              .from(notificationChannels)
              .where(eq(notificationChannels.type, 'email'))
              .limit(1);
            if (emailCh) {
              try {
                const cfg = ChannelConfigSchema.parse(
                  JSON.parse(decryptSecret(emailCh.configEnc, secretKey)),
                );
                if (cfg.type === 'email') {
                  await sendFn(
                    { ...cfg, to: prefs.emailOverride },
                    {
                      alertId: alert.id,
                      kind: 'firing',
                      severity: alert.severity,
                      title: `[Eskalasi On-Call Step ${nextStepIndex + 1}] ${alert.title}`,
                      body: `Anda sedang on-call pada jadwal ${sched.name}.`,
                    },
                  );
                  await db.insert(notificationLog).values({
                    alertId: alert.id,
                    channelId: emailCh.id,
                    kind: 'firing',
                    status: 'sent',
                    escalationStep: nextStepIndex + 1,
                  });
                  notified = true;
                }
              } catch (err) {
                await db.insert(notificationLog).values({
                  alertId: alert.id,
                  channelId: emailCh.id,
                  kind: 'firing',
                  status: 'failed',
                  escalationStep: nextStepIndex + 1,
                  error: err instanceof Error ? err.message : String(err),
                });
              }
            }
          }
        }
      }
    }

    const followingStep = steps[nextStepIndex + 1];
    const nextEscalationAt = followingStep
      ? new Date(now.getTime() + followingStep.delayMinutes * 60_000)
      : null;

    await db
      .update(alerts)
      .set({
        escalationStep: nextStepIndex + 1,
        nextEscalationAt,
        updatedAt: now,
      })
      .where(eq(alerts.id, alert.id));

    if (notified) {
      escalated++;
    }
  }

  return escalated;
}
