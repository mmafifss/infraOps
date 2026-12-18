import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './identity.js';
import { incidents } from './incidents.js';
import { assets, subnets } from './itam.js';
import { monitors } from './monitoring.js';

const inet = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'inet';
  },
});

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

export const serviceTierEnum = pgEnum('service_tier', ['tier0', 'tier1', 'tier2', 'tier3']);
export const serviceStateEnum = pgEnum('service_state', [
  'operational',
  'degraded',
  'outage',
  'unknown',
]);
export const componentCriticalityEnum = pgEnum('component_criticality', ['hard', 'soft']);

export const rotationTypeEnum = pgEnum('rotation_type', ['daily', 'weekly']);
export const escalationTargetTypeEnum = pgEnum('escalation_target_type', [
  'schedule',
  'user',
  'channel',
]);
export const statusUpdateKindEnum = pgEnum('status_update_kind', [
  'investigating',
  'identified',
  'monitoring',
  'resolved',
  'maintenance',
]);

export const networkVendorEnum = pgEnum('network_vendor', [
  'cisco_ios',
  'mikrotik',
  'juniper',
  'linux',
  'generic',
]);

export const discoveryScanTypeEnum = pgEnum('discovery_scan_type', ['ping_sweep', 'tcp_top100']);
export const discoveredHostStateEnum = pgEnum('discovered_host_state', [
  'new',
  'known',
  'ignored',
  'gone',
]);

export const integrationTypeEnum = pgEnum('integration_type', ['proxmox', 'vmware']);

// 5C — Service Catalog & Dependency Map
export const services = pgTable('services', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  tier: serviceTierEnum('tier').notNull().default('tier2'),
  ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
  statusPageVisible: boolean('status_page_visible').notNull().default(false),
  currentState: serviceStateEnum('current_state').notNull().default('unknown'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const serviceComponents = pgTable(
  'service_components',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    serviceId: uuid('service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'cascade' }),
    assetId: uuid('asset_id').references(() => assets.id, { onDelete: 'cascade' }),
    monitorId: uuid('monitor_id').references(() => monitors.id, { onDelete: 'cascade' }),
    subnetId: uuid('subnet_id').references(() => subnets.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('app'),
    criticality: componentCriticalityEnum('criticality').notNull().default('hard'),
  },
  (table) => [index('service_components_service_idx').on(table.serviceId)],
);

export const serviceDependencies = pgTable(
  'service_dependencies',
  {
    serviceId: uuid('service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'cascade' }),
    dependsOnServiceId: uuid('depends_on_service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.serviceId, table.dependsOnServiceId] })],
);

// 5D — On-call, Eskalasi & Status Page
export const oncallSchedules = pgTable('oncall_schedules', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  timezone: text('timezone').notNull().default('Asia/Jakarta'),
  rotationType: rotationTypeEnum('rotation_type').notNull().default('weekly'),
  handoffTime: text('handoff_time').notNull().default('09:00'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const oncallParticipants = pgTable(
  'oncall_participants',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    scheduleId: uuid('schedule_id')
      .notNull()
      .references(() => oncallSchedules.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
  },
  (table) => [index('oncall_participants_sched_idx').on(table.scheduleId, table.position)],
);

export const oncallOverrides = pgTable(
  'oncall_overrides',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    scheduleId: uuid('schedule_id')
      .notNull()
      .references(() => oncallSchedules.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    reason: text('reason'),
  },
  (table) => [index('oncall_overrides_sched_idx').on(table.scheduleId, table.startsAt, table.endsAt)],
);

export const escalationPolicies = pgTable('escalation_policies', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const escalationSteps = pgTable(
  'escalation_steps',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    policyId: uuid('policy_id')
      .notNull()
      .references(() => escalationPolicies.id, { onDelete: 'cascade' }),
    stepOrder: integer('step_order').notNull(),
    delayMinutes: integer('delay_minutes').notNull().default(10),
    targetType: escalationTargetTypeEnum('target_type').notNull(),
    targetId: uuid('target_id').notNull(),
  },
  (table) => [index('escalation_steps_policy_idx').on(table.policyId, table.stepOrder)],
);

export const statusUpdates = pgTable(
  'status_updates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    incidentId: uuid('incident_id').references(() => incidents.id, { onDelete: 'set null' }),
    serviceId: uuid('service_id').references(() => services.id, { onDelete: 'set null' }),
    kind: statusUpdateKindEnum('kind').notNull().default('investigating'),
    message: text('message').notNull(),
    publishedBy: uuid('published_by').references(() => users.id, { onDelete: 'set null' }),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('status_updates_published_idx').on(table.publishedAt)],
);

export const userNotificationPrefs = pgTable('user_notification_prefs', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  telegramChatIdEnc: bytea('telegram_chat_id_enc'),
  phoneEnc: bytea('phone_enc'),
  emailOverride: text('email_override'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// 5E — Network Config Backup & Discovery
export const networkDevices = pgTable('network_devices', {
  assetId: uuid('asset_id')
    .primaryKey()
    .references(() => assets.id, { onDelete: 'cascade' }),
  vendor: networkVendorEnum('vendor').notNull().default('cisco_ios'),
  sshHost: text('ssh_host').notNull(),
  sshPort: integer('ssh_port').notNull().default(22),
  credentialEnc: bytea('credential_enc').notNull(),
  hostKeyFingerprint: text('host_key_fingerprint'),
  backupCron: text('backup_cron').notNull().default('0 3 * * *'),
  lastBackupAt: timestamp('last_backup_at', { withTimezone: true }),
  lastBackupStatus: text('last_backup_status'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const configSnapshots = pgTable(
  'config_snapshots',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    contentSha256: text('content_sha256').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
    changedFromPrevious: boolean('changed_from_previous').notNull().default(false),
  },
  (table) => [index('config_snapshots_asset_captured_idx').on(table.assetId, table.capturedAt)],
);

export const discoveryScans = pgTable('discovery_scans', {
  id: uuid('id').defaultRandom().primaryKey(),
  subnetId: uuid('subnet_id')
    .notNull()
    .references(() => subnets.id, { onDelete: 'cascade' }),
  scanType: discoveryScanTypeEnum('scan_type').notNull().default('ping_sweep'),
  scheduleCron: text('schedule_cron').notNull().default('0 4 * * *'),
  lastRunAt: timestamp('last_run_at', { withTimezone: true }),
  isActive: boolean('is_active').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const discoveredHosts = pgTable(
  'discovered_hosts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    scanId: uuid('scan_id')
      .notNull()
      .references(() => discoveryScans.id, { onDelete: 'cascade' }),
    subnetId: uuid('subnet_id')
      .notNull()
      .references(() => subnets.id, { onDelete: 'cascade' }),
    ipAddress: inet('ip_address').notNull(),
    mac: text('mac'),
    hostnameRdns: text('hostname_rdns'),
    openPorts: integer('open_ports').array().notNull().default([]),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    missedScansCount: integer('missed_scans_count').notNull().default(0),
    state: discoveredHostStateEnum('state').notNull().default('new'),
    matchedAssetId: uuid('matched_asset_id').references(() => assets.id, { onDelete: 'set null' }),
  },
  (table) => [index('discovered_hosts_subnet_ip_idx').on(table.subnetId, table.ipAddress)],
);

// 5F — Integrasi Proxmox / VMware
export const integrations = pgTable('integrations', {
  id: uuid('id').defaultRandom().primaryKey(),
  type: integrationTypeEnum('type').notNull(),
  name: text('name').notNull(),
  baseUrl: text('base_url').notNull(),
  credentialEnc: bytea('credential_enc').notNull(),
  syncCron: text('sync_cron').notNull().default('*/15 * * * *'),
  lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
  lastStatus: text('last_status'),
  config: jsonb('config').notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const integrationSyncLog = pgTable(
  'integration_sync_log',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    integrationId: uuid('integration_id')
      .notNull()
      .references(() => integrations.id, { onDelete: 'cascade' }),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdCount: integer('created_count').notNull().default(0),
    updatedCount: integer('updated_count').notNull().default(0),
    retiredCount: integer('retired_count').notNull().default(0),
    error: text('error'),
  },
  (table) => [index('integration_sync_log_int_idx').on(table.integrationId, table.startedAt)],
);
