import {
  and,
  eq,
  gte,
  inArray,
  lte,
  or,
  type Database,
} from '@infraops/db';
import {
  alerts,
  maintenanceWindows,
  notificationChannels,
  notificationLog,
} from '@infraops/db';
import {
  ChannelConfigSchema,
  decryptSecret,
  dispatchNotification,
  sha256Hex,
  type NotificationPayload,
} from '@infraops/shared';

export type AlertSource =
  | 'monitor'
  | 'ssl'
  | 'metric'
  | 'backup'
  | 'log_rule'
  | 'firewall_review'
  | 'capacity_forecast'
  | 'eol'
  | 'cron'
  | 'action_item'
  | 'oncall_gap'
  | 'config_changed'
  | 'discovery';
export type AlertSeverity = 'critical' | 'warning' | 'info';

const SEVERITY_RANK: Record<AlertSeverity, number> = {
  info: 1,
  warning: 2,
  critical: 3,
};

export interface AlertEventInput {
  source: AlertSource;
  sourceRefId: string;
  assetId?: string | null;
  monitorId?: string | null;
  severity: AlertSeverity;
  title: string;
  detail: Record<string, unknown>;
  isProblem: boolean;
}

export function buildAlertFingerprint(
  source: AlertSource,
  sourceRefId: string,
  assetId?: string | null,
): string {
  return sha256Hex(`${source}|${sourceRefId}|${assetId ?? ''}`);
}

export async function isSuppressedByMaintenance(
  db: Database,
  now: Date,
  assetId?: string | null,
  monitorId?: string | null,
): Promise<boolean> {
  const scopeConds = [eq(maintenanceWindows.scope, 'all')];
  if (assetId) {
    scopeConds.push(
      and(eq(maintenanceWindows.scope, 'asset'), eq(maintenanceWindows.assetId, assetId))!,
    );
  }
  if (monitorId) {
    scopeConds.push(
      and(eq(maintenanceWindows.scope, 'monitor'), eq(maintenanceWindows.monitorId, monitorId))!,
    );
  }

  const rows = await db
    .select({ id: maintenanceWindows.id })
    .from(maintenanceWindows)
    .where(
      and(
        eq(maintenanceWindows.suppressAlerts, true),
        lte(maintenanceWindows.startsAt, now),
        gte(maintenanceWindows.endsAt, now),
        or(...scopeConds),
      ),
    )
    .limit(1);

  return rows.length > 0;
}

export async function sendAlertNotifications(
  db: Database,
  secretKey: string,
  alertId: string,
  payload: NotificationPayload,
  sendFn = dispatchNotification,
): Promise<void> {
  const channels = await db
    .select()
    .from(notificationChannels)
    .where(eq(notificationChannels.isActive, true));

  for (const ch of channels) {
    if (SEVERITY_RANK[payload.severity] < SEVERITY_RANK[ch.minSeverity]) {
      continue;
    }

    try {
      const decrypted = decryptSecret(ch.configEnc, secretKey);
      const config = ChannelConfigSchema.parse(JSON.parse(decrypted));
      await sendFn(config, { ...payload, alertId });
      await db.insert(notificationLog).values({
        alertId,
        channelId: ch.id,
        kind: payload.kind === 'test' ? 'firing' : payload.kind,
        status: 'sent',
      });
    } catch (err) {
      await db.insert(notificationLog).values({
        alertId,
        channelId: ch.id,
        kind: payload.kind === 'test' ? 'firing' : payload.kind,
        status: 'failed',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

export async function processAlertEvent(
  db: Database,
  secretKey: string,
  event: AlertEventInput,
  now = new Date(),
  sendFn = dispatchNotification,
): Promise<{ action: 'created' | 'deduped' | 'suppressed' | 'unsuppressed' | 'resolved' | 'noop'; alertId?: string }> {
  const fingerprint = buildAlertFingerprint(event.source, event.sourceRefId, event.assetId);

  const [openAlert] = await db
    .select()
    .from(alerts)
    .where(
      and(
        eq(alerts.fingerprint, fingerprint),
        inArray(alerts.state, ['firing', 'acknowledged', 'suppressed']),
      ),
    )
    .limit(1);

  if (!event.isProblem) {
    if (!openAlert) {
      return { action: 'noop' };
    }
    const wasSuppressed = openAlert.state === 'suppressed';
    await db
      .update(alerts)
      .set({
        state: 'resolved',
        resolvedAt: now,
        updatedAt: now,
      })
      .where(eq(alerts.id, openAlert.id));

    if (!wasSuppressed) {
      await sendAlertNotifications(
        db,
        secretKey,
        openAlert.id,
        {
          kind: 'resolved',
          severity: openAlert.severity,
          title: `Pulih: ${openAlert.title}`,
          body: `Kondisi kembali normal pada ${now.toISOString()}`,
        },
        sendFn,
      );
    }
    return { action: 'resolved', alertId: openAlert.id };
  }

  const inMaintenance = await isSuppressedByMaintenance(db, now, event.assetId, event.monitorId);

  if (!openAlert) {
    const initialState = inMaintenance ? 'suppressed' : 'firing';
    const [created] = await db
      .insert(alerts)
      .values({
        source: event.source,
        sourceRefId: event.sourceRefId,
        assetId: event.assetId ?? null,
        severity: event.severity,
        fingerprint,
        title: event.title,
        detail: event.detail,
        state: initialState,
        firstFiredAt: now,
        lastFiredAt: now,
      })
      .returning();

    if (created && initialState === 'firing') {
      await sendAlertNotifications(
        db,
        secretKey,
        created.id,
        {
          kind: 'firing',
          severity: event.severity,
          title: event.title,
          body: JSON.stringify(event.detail),
        },
        sendFn,
      );
      return { action: 'created', alertId: created.id };
    }
    return { action: 'suppressed', alertId: created?.id };
  }

  // Existing open alert -> dedup, but handle maintenance transitions
  if (openAlert.state === 'firing' && inMaintenance) {
    await db
      .update(alerts)
      .set({ state: 'suppressed', lastFiredAt: now, updatedAt: now })
      .where(eq(alerts.id, openAlert.id));
    return { action: 'suppressed', alertId: openAlert.id };
  }

  if (openAlert.state === 'suppressed' && !inMaintenance) {
    await db
      .update(alerts)
      .set({ state: 'firing', lastFiredAt: now, updatedAt: now })
      .where(eq(alerts.id, openAlert.id));

    await sendAlertNotifications(
      db,
      secretKey,
      openAlert.id,
      {
        kind: 'firing',
        severity: openAlert.severity,
        title: openAlert.title,
        body: JSON.stringify(event.detail),
      },
      sendFn,
    );
    return { action: 'unsuppressed', alertId: openAlert.id };
  }

  await db
    .update(alerts)
    .set({ lastFiredAt: now, updatedAt: now })
    .where(eq(alerts.id, openAlert.id));

  return { action: 'deduped', alertId: openAlert.id };
}

export async function processAlertReminders(
  db: Database,
  secretKey: string,
  now = new Date(),
  sendFn = dispatchNotification,
): Promise<number> {
  const firingAlerts = await db
    .select()
    .from(alerts)
    .where(eq(alerts.state, 'firing'));

  let sent = 0;
  for (const alert of firingAlerts) {
    if (alert.reminderCount >= 6) continue;
    const refTime = alert.lastRemindedAt ?? alert.firstFiredAt;
    if (now.getTime() - refTime.getTime() < 60 * 60_000) continue;

    await db
      .update(alerts)
      .set({
        lastRemindedAt: now,
        reminderCount: alert.reminderCount + 1,
        updatedAt: now,
      })
      .where(eq(alerts.id, alert.id));

    await sendAlertNotifications(
      db,
      secretKey,
      alert.id,
      {
        kind: 'reminder',
        severity: alert.severity,
        title: `Reminder (${alert.reminderCount + 1}/6): ${alert.title}`,
        body: `Alert masih aktif sejak ${alert.firstFiredAt.toISOString()}`,
      },
      sendFn,
    );
    sent++;
  }
  return sent;
}
