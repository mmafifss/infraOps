import {
  customType,
  index,
  integer,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './identity.js';

const inet = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'inet';
  },
});

const cidr = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'cidr';
  },
});

export const assetTypeEnum = pgEnum('asset_type', [
  'server',
  'vm',
  'router',
  'switch',
  'firewall',
  'nas',
  'workstation',
  'printer',
  'other',
]);

export const assetStatusEnum = pgEnum('asset_status', [
  'active',
  'maintenance',
  'spare',
  'retired',
]);

export const ipStatusEnum = pgEnum('ip_status', ['used', 'reserved', 'available']);

export const assets = pgTable(
  'assets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    seqNum: serial('seq_num').notNull(),
    hostname: text('hostname').notNull(),
    assetTag: text('asset_tag').notNull().unique(),
    type: assetTypeEnum('type').notNull().default('server'),
    os: text('os'),
    location: text('location'),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    vendor: text('vendor'),
    serialNumber: text('serial_number'),
    warrantyExpiry: timestamp('warranty_expiry', { withTimezone: true }),
    status: assetStatusEnum('status').notNull().default('active'),
    notes: text('notes'),
    osProductSlug: text('os_product_slug'),
    osCycle: text('os_cycle'),
    externalSource: text('external_source'),
    externalId: text('external_id'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('assets_hostname_idx').on(table.hostname),
    index('assets_status_idx').on(table.status),
    unique('assets_external_source_id_uniq').on(table.externalSource, table.externalId),
  ],
);

export const subnets = pgTable(
  'subnets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    cidr: cidr('cidr').notNull(),
    vlanId: integer('vlan_id'),
    site: text('site').notNull().default('default'),
    gateway: inet('gateway'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique('subnets_cidr_site_unique').on(table.cidr, table.site)],
);

export const ipAddresses = pgTable(
  'ip_addresses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    subnetId: uuid('subnet_id')
      .notNull()
      .references(() => subnets.id, { onDelete: 'cascade' }),
    assetId: uuid('asset_id').references(() => assets.id, { onDelete: 'set null' }),
    ipAddress: inet('ip_address').notNull(),
    status: ipStatusEnum('status').notNull().default('used'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('ip_addresses_subnet_ip_unique').on(table.subnetId, table.ipAddress),
    index('ip_addresses_asset_id_idx').on(table.assetId),
  ],
);
