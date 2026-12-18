import {
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './identity.js';
import { assets } from './itam.js';

export const docTypeEnum = pgEnum('doc_type', [
  'runbook',
  'sop',
  'topology',
  'howto',
  'vendor',
  'postmortem',
  'general',
]);

export const docStatusEnum = pgEnum('doc_status', ['draft', 'published', 'archived']);

export const glossaryCategoryEnum = pgEnum('glossary_category', [
  'network',
  'security',
  'server',
  'storage_backup',
  'monitoring',
  'incident_mgmt',
  'database',
  'cloud_virtualization',
  'general',
]);

export const docSpaces = pgTable('doc_spaces', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  description: text('description'),
  icon: text('icon').notNull().default('book-open'),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const documents = pgTable(
  'documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => docSpaces.id, { onDelete: 'cascade' }),
    parentId: uuid('parent_id'),
    title: text('title').notNull(),
    slug: text('slug').notNull(),
    docType: docTypeEnum('doc_type').notNull().default('general'),
    status: docStatusEnum('status').notNull().default('draft'),
    contentMarkdown: text('content_markdown').notNull().default(''),
    summary: text('summary'),
    tags: text('tags').array().notNull().default([]),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    reviewIntervalDays: integer('review_interval_days').default(180),
    nextReviewAt: timestamp('next_review_at', { withTimezone: true }),
    lastReviewedAt: timestamp('last_reviewed_at', { withTimezone: true }),
    currentVersion: integer('current_version').notNull().default(1),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('documents_space_slug_uniq').on(table.spaceId, table.slug),
    index('documents_space_idx').on(table.spaceId),
    index('documents_type_status_idx').on(table.docType, table.status),
  ],
);

export const documentVersions = pgTable(
  'document_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    title: text('title').notNull(),
    contentMarkdown: text('content_markdown').notNull(),
    editedBy: uuid('edited_by').references(() => users.id, { onDelete: 'set null' }),
    changeNote: text('change_note'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('doc_versions_doc_ver_uniq').on(table.documentId, table.version)],
);

export const documentAssetLinks = pgTable(
  'document_asset_links',
  {
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.documentId, table.assetId] })],
);

export const documentCategoryLinks = pgTable(
  'document_category_links',
  {
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    category: text('category').notNull(),
  },
  (table) => [primaryKey({ columns: [table.documentId, table.category] })],
);

export const documentAttachments = pgTable(
  'document_attachments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    filename: text('filename').notNull(),
    mime: text('mime').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    storagePath: text('storage_path').notNull(),
    uploadedBy: uuid('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('doc_attachments_doc_idx').on(table.documentId)],
);

export const documentTemplates = pgTable('document_templates', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull().unique(),
  docType: docTypeEnum('doc_type').notNull(),
  contentMarkdown: text('content_markdown').notNull(),
  isBuiltin: boolean('is_builtin').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const documentFavorites = pgTable(
  'document_favorites',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.userId, table.documentId] })],
);

export const glossaryTerms = pgTable('glossary_terms', {
  id: uuid('id').defaultRandom().primaryKey(),
  term: text('term').notNull().unique(),
  expansion: text('expansion'),
  definitionId: text('definition_id').notNull(),
  termEn: text('term_en'),
  category: glossaryCategoryEnum('category').notNull().default('general'),
  aliases: text('aliases').array().notNull().default([]),
  example: text('example'),
  seeAlso: uuid('see_also').array().notNull().default([]),
  autoLink: boolean('auto_link').notNull().default(true),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
