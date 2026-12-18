import { and, createPgClient, eq, isNotNull, isNull, lt, sql, type Database, ensureDailyPartitions } from '@infraops/db';
import {
  assets,
  discoveryScans,
  eolProducts,
  integrations,
  monitorChecks,
  monitors,
  networkDevices,
  sessions,
  settings,
} from '@infraops/db';
import type { AppEnv } from '@infraops/shared';
import { processAlertEvent, processAlertReminders } from './engine/alert-engine.js';
import { computeNextMonitorState } from './engine/monitor-state.js';
import { runBackupWatch } from './jobs/backup-watch.js';
import {
  evaluateLifecycleFindings,
  runCapacityForecastJob,
  syncEolProduct,
} from './jobs/capacity-eol-watch.js';
import { runActionItemReminders, runCronWatch } from './jobs/cron-watch.js';
import { runEscalationWatch } from './jobs/escalation-watch.js';
import { runFirewallReviewJob } from './jobs/firewall-review.js';
import { runIntegrationSync } from './jobs/integration-sync.js';
import { evaluateLogRules } from './jobs/log-rules-watch.js';
import { evaluateMetricsAndSilentAgents } from './jobs/metrics-watch.js';
import {
  collectNetworkDeviceBackup,
  runNmapDiscoveryScan,
} from './jobs/network-discovery-watch.js';
import { runExpiryAndMaintenanceReminders } from './jobs/reminders-watch.js';
import { runRollupAndPrune } from './jobs/rollup-prune.js';
import { runDatabaseBackup, runSelfMonitoringTick } from './jobs/self-monitor.js';
import { runProbe } from './probes/run-probe.js';

interface ClaimedMonitor {
  id: string;
  asset_id: string | null;
  name: string;
  type: 'http' | 'ping' | 'tcp' | 'ssl';
  target: string;
  port: number | null;
  expected_status: string;
  keyword: string | null;
  interval_seconds: number;
  timeout_ms: number;
  failure_threshold: number;
  recovery_threshold: number;
  degraded_latency_ms: number | null;
  ssl_warn_days: number[];
  current_state: 'up' | 'down' | 'degraded' | 'unknown';
  consecutive_failures: number;
  consecutive_successes: number;
}

async function getWorkerSettings(db: Database): Promise<{
  allowPrivateTargets: boolean;
  retentionDays: number;
}> {
  const rows = await db.select().from(settings);
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    allowPrivateTargets: map.get('allow_private_targets') !== false,
    retentionDays: Number(map.get('retention_days') ?? 30),
  };
}

export async function claimDueMonitors(
  db: Database,
  limit: number,
): Promise<ClaimedMonitor[]> {
  const res = await db.execute(sql`
    WITH due AS (
      SELECT id
      FROM monitors
      WHERE is_active = true
        AND next_run_at <= now()
        AND (locked_until IS NULL OR locked_until < now())
      ORDER BY next_run_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT ${limit}
    )
    UPDATE monitors m
    SET locked_until = now() + interval '2 minutes'
    FROM due
    WHERE m.id = due.id
    RETURNING
      m.id, m.asset_id, m.name, m.type, m.target, m.port,
      m.expected_status, m.keyword, m.interval_seconds, m.timeout_ms,
      m.failure_threshold, m.recovery_threshold, m.degraded_latency_ms,
      m.ssl_warn_days, m.current_state, m.consecutive_failures, m.consecutive_successes
  `);
  return res.rows as unknown as ClaimedMonitor[];
}

export async function executeMonitorTick(db: Database, env: AppEnv): Promise<number> {
  const cfg = await getWorkerSettings(db);
  const claimed = await claimDueMonitors(db, env.WORKER_CONCURRENCY);
  if (claimed.length === 0) return 0;

  await Promise.all(
    claimed.map(async (m) => {
      const now = new Date();
      const probeRes = await runProbe({
        type: m.type,
        target: m.target,
        port: m.port,
        expectedStatus: m.expected_status,
        keyword: m.keyword,
        timeoutMs: m.timeout_ms,
        allowPrivateTargets: cfg.allowPrivateTargets,
      });

      const transition = computeNextMonitorState(
        {
          currentState: m.current_state,
          consecutiveFailures: m.consecutive_failures,
          consecutiveSuccesses: m.consecutive_successes,
          failureThreshold: m.failure_threshold,
          recoveryThreshold: m.recovery_threshold,
          degradedLatencyMs: m.degraded_latency_ms,
        },
        probeRes.status,
        probeRes.latencyMs,
      );

      await db.insert(monitorChecks).values({
        monitorId: m.id,
        status: transition.checkStatus,
        latencyMs: probeRes.latencyMs,
        statusCode: probeRes.statusCode,
        error: probeRes.error,
        checkedAt: now,
      });

      const intervalSec = Math.max(30, m.interval_seconds);
      const nextRunAt = new Date(now.getTime() + intervalSec * 1000);

      await db
        .update(monitors)
        .set({
          currentState: transition.nextState,
          consecutiveFailures: transition.consecutiveFailures,
          consecutiveSuccesses: transition.consecutiveSuccesses,
          ...(transition.stateChanged ? { stateSince: now } : {}),
          ...(probeRes.sslExpiryDate ? { sslExpiryDate: probeRes.sslExpiryDate } : {}),
          nextRunAt,
          lockedUntil: null,
          updatedAt: now,
        })
        .where(eq(monitors.id, m.id));

      await db
        .execute(
          sql`SELECT pg_notify('infraops_events', ${JSON.stringify({
            event: 'monitor.state',
            data: {
              monitorId: m.id,
              state: transition.nextState,
              stateChanged: transition.stateChanged,
              latencyMs: probeRes.latencyMs,
              checkedAt: now.toISOString(),
            },
          })})`,
        )
        .catch(() => undefined);

      if (transition.nextState === 'down') {
        await processAlertEvent(
          db,
          env.APP_SECRET_KEY,
          {
            source: 'monitor',
            sourceRefId: m.id,
            assetId: m.asset_id,
            monitorId: m.id,
            severity: 'critical',
            title: `Monitor DOWN: ${m.name}`,
            detail: { target: m.target, type: m.type, error: probeRes.error },
            isProblem: true,
          },
          now,
        );
      } else if (transition.nextState === 'up') {
        await processAlertEvent(
          db,
          env.APP_SECRET_KEY,
          {
            source: 'monitor',
            sourceRefId: m.id,
            assetId: m.asset_id,
            monitorId: m.id,
            severity: 'critical',
            title: `Monitor DOWN: ${m.name}`,
            detail: { target: m.target, type: m.type },
            isProblem: false,
          },
          now,
        );
      }

      // SSL warning threshold check
      if (
        m.type === 'ssl' &&
        typeof probeRes.sslDaysRemaining === 'number' &&
        probeRes.sslDaysRemaining >= 0
      ) {
        const warnDays = Array.isArray(m.ssl_warn_days) ? m.ssl_warn_days : [30, 14, 7, 3, 1];
        const minThreshold = Math.max(...warnDays.filter((d) => probeRes.sslDaysRemaining! <= d), -1);
        if (minThreshold >= 0) {
          await processAlertEvent(
            db,
            env.APP_SECRET_KEY,
            {
              source: 'ssl',
              sourceRefId: m.id,
              assetId: m.asset_id,
              monitorId: m.id,
              severity: probeRes.sslDaysRemaining <= 7 ? 'critical' : 'warning',
              title: `SSL akan kedaluwarsa (${probeRes.sslDaysRemaining} hari): ${m.name}`,
              detail: {
                target: m.target,
                daysRemaining: probeRes.sslDaysRemaining,
                issuer: probeRes.sslIssuer,
              },
              isProblem: true,
            },
            now,
          );
        }
      }
    }),
  );

  return claimed.length;
}

export async function startWorkerLoop(db: Database, env: AppEnv) {
  await ensureDailyPartitions(db, 'monitor_checks', 7);
  await ensureDailyPartitions(db, 'metric_samples', 7);
  await ensureDailyPartitions(db, 'log_events', 7);
  let stopped = false;

  // Listen for manual job triggers from API
  const jobListener = createPgClient(env.DATABASE_URL);
  await jobListener
    .connect()
    .then(() => jobListener.query('LISTEN infraops_jobs'))
    .catch(() => undefined);
  jobListener.on('notification', (msg) => {
    if (msg.channel !== 'infraops_jobs' || !msg.payload) return;
    try {
      const payload = JSON.parse(msg.payload) as {
        job?: string;
        assetId?: string;
        scanId?: string;
        integrationId?: string;
      };
      if (payload.job === 'network_backup' && payload.assetId) {
        void collectNetworkDeviceBackup(db, env.APP_SECRET_KEY, payload.assetId).catch((err) =>
          console.error('Manual network backup error:', err),
        );
      } else if (payload.job === 'discovery_scan' && payload.scanId) {
        void runNmapDiscoveryScan(db, env.APP_SECRET_KEY, payload.scanId).catch((err) =>
          console.error('Manual discovery scan error:', err),
        );
      } else if (payload.job === 'integration_sync' && payload.integrationId) {
        void runIntegrationSync(db, env.APP_SECRET_KEY, payload.integrationId).catch((err) =>
          console.error('Manual integration sync error:', err),
        );
      }
    } catch {
      // ignore malformed job payload
    }
  });

  const probeTimer = setInterval(async () => {
    if (stopped) return;
    try {
      await executeMonitorTick(db, env);
    } catch (err) {
      console.error('Worker probe tick error:', err);
    }
  }, 5_000);

  const watchTimer = setInterval(async () => {
    if (stopped) return;
    try {
      await runSelfMonitoringTick(db);
      await evaluateMetricsAndSilentAgents(db, env.APP_SECRET_KEY);
      await runBackupWatch(db, env.APP_SECRET_KEY);
      await runCronWatch(db, env.APP_SECRET_KEY);
      await runEscalationWatch(db, env.APP_SECRET_KEY);
      await evaluateLogRules(db, env.APP_SECRET_KEY);
      await runFirewallReviewJob(db, env.APP_SECRET_KEY);
      await runExpiryAndMaintenanceReminders(db, env.APP_SECRET_KEY);
      await runActionItemReminders(db, env.APP_SECRET_KEY);
    } catch (err) {
      console.error('Worker watch tick error:', err);
    }
  }, 60_000);

  let lastDailyMaintenanceDate = '';
  let lastEolSyncAt = 0;

  const maintenanceTimer = setInterval(async () => {
    if (stopped) return;
    try {
      const now = new Date();
      await processAlertReminders(db, env.APP_SECRET_KEY, now);
      await runCapacityForecastJob(db, env.APP_SECRET_KEY, now);
      await evaluateLifecycleFindings(db, env.APP_SECRET_KEY, now);

      // Hourly integration sync for integrations due >= 55m
      const activeIntegrations = await db.select().from(integrations);
      for (const intRow of activeIntegrations) {
        const due =
          !intRow.lastSyncedAt || now.getTime() - intRow.lastSyncedAt.getTime() >= 55 * 60_000;
        if (due) {
          await runIntegrationSync(db, env.APP_SECRET_KEY, intRow.id).catch((err) =>
            console.error(`Integration sync failed (${intRow.id}):`, err),
          );
        }
      }

      // Daily network device SSH backup & scheduled nmap discovery (>= 23h since last run)
      const activeDevices = await db.select().from(networkDevices);
      for (const dev of activeDevices) {
        const due = !dev.lastBackupAt || now.getTime() - dev.lastBackupAt.getTime() >= 23 * 3600_000;
        if (due) {
          await collectNetworkDeviceBackup(db, env.APP_SECRET_KEY, dev.assetId).catch((err) =>
            console.error(`Network backup failed (${dev.assetId}):`, err),
          );
        }
      }

      const activeScans = await db
        .select()
        .from(discoveryScans)
        .where(eq(discoveryScans.isActive, true));
      for (const scan of activeScans) {
        if (!scan.scheduleCron) continue;
        const due = !scan.lastRunAt || now.getTime() - scan.lastRunAt.getTime() >= 23 * 3600_000;
        if (due) {
          await runNmapDiscoveryScan(db, env.APP_SECRET_KEY, scan.id).catch((err) =>
            console.error(`Discovery scan failed (${scan.id}):`, err),
          );
        }
      }

      // Weekly EOL product sync (every 7 days)
      if (now.getTime() - lastEolSyncAt >= 7 * 86_400_000) {
        lastEolSyncAt = now.getTime();
        const slugRows = await db
          .selectDistinct({ slug: assets.osProductSlug })
          .from(assets)
          .where(and(isNull(assets.deletedAt), isNotNull(assets.osProductSlug)));
        const existingEol = await db.select().from(eolProducts);
        const eolMap = new Map(existingEol.map((e) => [e.slug, e.syncedAt]));
        for (const r of slugRows) {
          if (!r.slug) continue;
          const syncedAt = eolMap.get(r.slug);
          if (!syncedAt || now.getTime() - syncedAt.getTime() >= 7 * 86_400_000) {
            await syncEolProduct(db, r.slug).catch(() => undefined);
          }
        }
      }

      // Daily 03:00 WIB (Asia/Jakarta) maintenance: rollup/prune, pg_dump, expired sessions
      const wibParts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        hour12: false,
      }).formatToParts(now);
      const getPart = (t: string) => wibParts.find((p) => p.type === t)?.value ?? '';
      const todayWib = `${getPart('year')}-${getPart('month')}-${getPart('day')}`;
      const hourWib = Number(getPart('hour'));

      if (hourWib === 3 && lastDailyMaintenanceDate !== todayWib) {
        lastDailyMaintenanceDate = todayWib;
        const { retentionDays } = await getWorkerSettings(db);
        await runRollupAndPrune(db, retentionDays, now);
        await runDatabaseBackup(env.DATABASE_URL);
        await db.delete(sessions).where(lt(sessions.expiresAt, now));
      }
    } catch (err) {
      console.error('Worker maintenance tick error:', err);
    }
  }, 60 * 60_000);

  return {
    stop: () => {
      stopped = true;
      clearInterval(probeTimer);
      clearInterval(watchTimer);
      clearInterval(maintenanceTimer);
      void jobListener.end().catch(() => undefined);
    },
  };
}
