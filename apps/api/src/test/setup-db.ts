import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, type Database, type DbPool, migrate, sql } from '@infraops/db';
import { type AppEnv, parseEnv } from '@infraops/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function getTestEnv() {
  return parseEnv({
    NODE_ENV: 'test',
    DATABASE_URL:
      process.env.TEST_DATABASE_URL ??
      (process.env.CI ? process.env.DATABASE_URL : undefined) ??
      'postgresql://infraops:infraops@localhost:5433/infraops_test',
    APP_SECRET_KEY: Buffer.alloc(32, 9).toString('base64'),
    SEED_ADMIN_EMAIL: 'admin@infraops.local',
    SEED_ADMIN_PASSWORD: 'ChangeMe123!',
    SEED_ADMIN_NAME: 'Admin InfraOps',
  });
}

export async function createTestDb(): Promise<{ db: Database; pool: DbPool; env: AppEnv }> {
  const env = getTestEnv();
  const { db, pool } = createDb(env.DATABASE_URL);
  const migrationsFolder = path.resolve(__dirname, '../../../../packages/db/drizzle');
  await migrate(db, { migrationsFolder });
  return { db, pool, env };
}

export async function truncateIdentityTables(db: ReturnType<typeof createDb>['db']) {
  await db.execute(
    sql`TRUNCATE TABLE glossary_terms, document_favorites, document_templates, document_attachments, document_category_links, document_asset_links, document_versions, documents, doc_spaces, integration_sync_log, integrations, discovered_hosts, discovery_scans, config_snapshots, network_devices, user_notification_prefs, status_updates, escalation_steps, escalation_policies, oncall_overrides, oncall_participants, oncall_schedules, service_dependencies, service_components, services, action_items, postmortems, change_assets, changes, cron_runs, cron_monitors, lifecycle_findings, eol_cycles, eol_products, capacity_forecasts, maintenance_tasks, licenses, log_rules, log_hourly_stats, log_events, firewall_rule_history, firewall_rules, contacts, runbook_versions, runbooks, incident_events, incidents, restore_tests, backup_runs, backup_jobs, metric_samples, notification_log, alert_routes, notification_channels, alerts, maintenance_windows, monitor_daily_stats, monitor_checks, monitors, ip_addresses, subnets, assets, audit_log, sessions, api_tokens, users, settings CASCADE`,
  );
}
