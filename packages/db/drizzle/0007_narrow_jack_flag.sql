CREATE TYPE "public"."doc_status" AS ENUM('draft', 'published', 'archived');--> statement-breakpoint
CREATE TYPE "public"."doc_type" AS ENUM('runbook', 'sop', 'topology', 'howto', 'vendor', 'postmortem', 'general');--> statement-breakpoint
CREATE TYPE "public"."glossary_category" AS ENUM('network', 'security', 'server', 'storage_backup', 'monitoring', 'incident_mgmt', 'database', 'cloud_virtualization', 'general');--> statement-breakpoint
ALTER TYPE "public"."alert_source" ADD VALUE 'warranty';--> statement-breakpoint
ALTER TYPE "public"."alert_source" ADD VALUE 'license';--> statement-breakpoint
ALTER TYPE "public"."alert_source" ADD VALUE 'maintenance_task';--> statement-breakpoint
ALTER TYPE "public"."alert_source" ADD VALUE 'doc_review';--> statement-breakpoint
CREATE TABLE "doc_spaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text,
	"icon" text DEFAULT 'book-open' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doc_spaces_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "document_asset_links" (
	"document_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	CONSTRAINT "document_asset_links_document_id_asset_id_pk" PRIMARY KEY("document_id","asset_id")
);
--> statement-breakpoint
CREATE TABLE "document_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"filename" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"storage_path" text NOT NULL,
	"uploaded_by" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_category_links" (
	"document_id" uuid NOT NULL,
	"category" text NOT NULL,
	CONSTRAINT "document_category_links_document_id_category_pk" PRIMARY KEY("document_id","category")
);
--> statement-breakpoint
CREATE TABLE "document_favorites" (
	"user_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	CONSTRAINT "document_favorites_user_id_document_id_pk" PRIMARY KEY("user_id","document_id")
);
--> statement-breakpoint
CREATE TABLE "document_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"doc_type" "doc_type" NOT NULL,
	"content_markdown" text NOT NULL,
	"is_builtin" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_templates_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "document_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"title" text NOT NULL,
	"content_markdown" text NOT NULL,
	"edited_by" uuid,
	"change_note" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"parent_id" uuid,
	"title" text NOT NULL,
	"slug" text NOT NULL,
	"doc_type" "doc_type" DEFAULT 'general' NOT NULL,
	"status" "doc_status" DEFAULT 'draft' NOT NULL,
	"content_markdown" text DEFAULT '' NOT NULL,
	"summary" text,
	"tags" text[] DEFAULT '{}' NOT NULL,
	"owner_user_id" uuid,
	"review_interval_days" integer DEFAULT 180,
	"next_review_at" timestamp with time zone,
	"last_reviewed_at" timestamp with time zone,
	"current_version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "glossary_terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"term" text NOT NULL,
	"expansion" text,
	"definition_id" text NOT NULL,
	"term_en" text,
	"category" "glossary_category" DEFAULT 'general' NOT NULL,
	"aliases" text[] DEFAULT '{}' NOT NULL,
	"example" text,
	"see_also" uuid[] DEFAULT '{}' NOT NULL,
	"auto_link" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "glossary_terms_term_unique" UNIQUE("term")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "preferences" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "document_asset_links" ADD CONSTRAINT "document_asset_links_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_asset_links" ADD CONSTRAINT "document_asset_links_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_attachments" ADD CONSTRAINT "document_attachments_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_attachments" ADD CONSTRAINT "document_attachments_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_category_links" ADD CONSTRAINT "document_category_links_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_favorites" ADD CONSTRAINT "document_favorites_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_favorites" ADD CONSTRAINT "document_favorites_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_edited_by_users_id_fk" FOREIGN KEY ("edited_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_space_id_doc_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."doc_spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "glossary_terms" ADD CONSTRAINT "glossary_terms_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "doc_attachments_doc_idx" ON "document_attachments" USING btree ("document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "doc_versions_doc_ver_uniq" ON "document_versions" USING btree ("document_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "documents_space_slug_uniq" ON "documents" USING btree ("space_id","slug");--> statement-breakpoint
CREATE INDEX "documents_space_idx" ON "documents" USING btree ("space_id");--> statement-breakpoint
CREATE INDEX "documents_type_status_idx" ON "documents" USING btree ("doc_type","status");