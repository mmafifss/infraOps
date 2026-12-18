CREATE TYPE "public"."action_priority" AS ENUM('low', 'medium', 'high');--> statement-breakpoint
CREATE TYPE "public"."action_status" AS ENUM('open', 'in_progress', 'done', 'wont_do');--> statement-breakpoint
CREATE TYPE "public"."capacity_metric" AS ENUM('disk', 'ram', 'cpu');--> statement-breakpoint
CREATE TYPE "public"."change_risk" AS ENUM('low', 'medium', 'high');--> statement-breakpoint
CREATE TYPE "public"."change_status" AS ENUM('draft', 'approved', 'in_progress', 'completed', 'failed', 'rolled_back', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."change_type" AS ENUM('standard', 'normal', 'emergency');--> statement-breakpoint
CREATE TYPE "public"."cron_run_status" AS ENUM('running', 'success', 'failed');--> statement-breakpoint
CREATE TYPE "public"."lifecycle_kind" AS ENUM('os_eol', 'os_eol_soon', 'warranty_expired');--> statement-breakpoint
CREATE TYPE "public"."lifecycle_state" AS ENUM('open', 'accepted_risk', 'resolved');--> statement-breakpoint
CREATE TYPE "public"."postmortem_status" AS ENUM('draft', 'published');--> statement-breakpoint
CREATE TYPE "public"."component_criticality" AS ENUM('hard', 'soft');--> statement-breakpoint
CREATE TYPE "public"."discovered_host_state" AS ENUM('new', 'known', 'ignored', 'gone');--> statement-breakpoint
CREATE TYPE "public"."discovery_scan_type" AS ENUM('ping_sweep', 'tcp_top100');--> statement-breakpoint
CREATE TYPE "public"."escalation_target_type" AS ENUM('schedule', 'user', 'channel');--> statement-breakpoint
CREATE TYPE "public"."integration_type" AS ENUM('proxmox', 'vmware');--> statement-breakpoint
CREATE TYPE "public"."network_vendor" AS ENUM('cisco_ios', 'mikrotik', 'juniper', 'linux', 'generic');--> statement-breakpoint
CREATE TYPE "public"."rotation_type" AS ENUM('daily', 'weekly');--> statement-breakpoint
CREATE TYPE "public"."service_state" AS ENUM('operational', 'degraded', 'outage', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."service_tier" AS ENUM('tier0', 'tier1', 'tier2', 'tier3');--> statement-breakpoint
CREATE TYPE "public"."status_update_kind" AS ENUM('investigating', 'identified', 'monitoring', 'resolved', 'maintenance');--> statement-breakpoint
ALTER TYPE "public"."api_token_scope" ADD VALUE 'cron';--> statement-breakpoint
ALTER TYPE "public"."api_token_scope" ADD VALUE 'metrics';--> statement-breakpoint
ALTER TYPE "public"."alert_source" ADD VALUE 'capacity_forecast';--> statement-breakpoint
ALTER TYPE "public"."alert_source" ADD VALUE 'eol';--> statement-breakpoint
ALTER TYPE "public"."alert_source" ADD VALUE 'cron';--> statement-breakpoint
ALTER TYPE "public"."alert_source" ADD VALUE 'action_item';--> statement-breakpoint
ALTER TYPE "public"."alert_source" ADD VALUE 'oncall_gap';--> statement-breakpoint
ALTER TYPE "public"."alert_source" ADD VALUE 'config_changed';--> statement-breakpoint
ALTER TYPE "public"."alert_source" ADD VALUE 'discovery';--> statement-breakpoint
CREATE TABLE "action_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"postmortem_id" uuid,
	"incident_id" uuid,
	"title" text NOT NULL,
	"owner_id" uuid,
	"due_date" timestamp with time zone NOT NULL,
	"priority" "action_priority" DEFAULT 'medium' NOT NULL,
	"status" "action_status" DEFAULT 'open' NOT NULL,
	"done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "capacity_forecasts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"metric" "capacity_metric" NOT NULL,
	"mount" text DEFAULT '' NOT NULL,
	"slope_per_day" real DEFAULT 0 NOT NULL,
	"r_squared" real DEFAULT 0 NOT NULL,
	"projected_full_at" timestamp with time zone,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capacity_forecasts_asset_metric_mount_uniq" UNIQUE("asset_id","metric","mount")
);
--> statement-breakpoint
CREATE TABLE "change_assets" (
	"change_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	CONSTRAINT "change_assets_change_id_asset_id_pk" PRIMARY KEY("change_id","asset_id")
);
--> statement-breakpoint
CREATE TABLE "changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" serial NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"asset_id" uuid,
	"service_id" uuid,
	"type" "change_type" DEFAULT 'normal' NOT NULL,
	"risk" "change_risk" DEFAULT 'low' NOT NULL,
	"planned_start" timestamp with time zone NOT NULL,
	"planned_end" timestamp with time zone NOT NULL,
	"actual_start" timestamp with time zone,
	"actual_end" timestamp with time zone,
	"rollback_plan" text NOT NULL,
	"status" "change_status" DEFAULT 'draft' NOT NULL,
	"needs_review" boolean DEFAULT false NOT NULL,
	"requested_by" uuid,
	"approved_by" uuid,
	"outcome_notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cron_monitors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid,
	"name" text NOT NULL,
	"schedule_cron" text NOT NULL,
	"timezone" text DEFAULT 'Asia/Jakarta' NOT NULL,
	"grace_minutes" integer DEFAULT 30 NOT NULL,
	"max_duration_seconds" integer DEFAULT 3600 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cron_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"monitor_id" uuid NOT NULL,
	"status" "cron_run_status" NOT NULL,
	"exit_code" integer,
	"output_tail" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "eol_cycles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"cycle" text NOT NULL,
	"release_date" timestamp with time zone,
	"eol_date" timestamp with time zone,
	"lts" boolean DEFAULT false NOT NULL,
	"latest_version" text,
	CONSTRAINT "eol_cycles_product_cycle_uniq" UNIQUE("product_id","cycle")
);
--> statement-breakpoint
CREATE TABLE "eol_products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "eol_products_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "lifecycle_findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"kind" "lifecycle_kind" NOT NULL,
	"eol_date" timestamp with time zone,
	"state" "lifecycle_state" DEFAULT 'open' NOT NULL,
	"accepted_by" uuid,
	"accepted_reason" text,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "postmortems" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"incident_id" uuid NOT NULL,
	"summary" text NOT NULL,
	"impact" text NOT NULL,
	"timeline_md" text NOT NULL,
	"root_cause" text NOT NULL,
	"what_went_well" text DEFAULT '' NOT NULL,
	"what_went_wrong" text DEFAULT '' NOT NULL,
	"lessons" text DEFAULT '' NOT NULL,
	"status" "postmortem_status" DEFAULT 'draft' NOT NULL,
	"published_at" timestamp with time zone,
	"author_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "postmortems_incident_id_unique" UNIQUE("incident_id")
);
--> statement-breakpoint
CREATE TABLE "config_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"content" text NOT NULL,
	"content_sha256" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"changed_from_previous" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discovered_hosts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scan_id" uuid NOT NULL,
	"subnet_id" uuid NOT NULL,
	"ip_address" "inet" NOT NULL,
	"mac" text,
	"hostname_rdns" text,
	"open_ports" integer[] DEFAULT '{}' NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"missed_scans_count" integer DEFAULT 0 NOT NULL,
	"state" "discovered_host_state" DEFAULT 'new' NOT NULL,
	"matched_asset_id" uuid
);
--> statement-breakpoint
CREATE TABLE "discovery_scans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subnet_id" uuid NOT NULL,
	"scan_type" "discovery_scan_type" DEFAULT 'ping_sweep' NOT NULL,
	"schedule_cron" text DEFAULT '0 4 * * *' NOT NULL,
	"last_run_at" timestamp with time zone,
	"is_active" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "escalation_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "escalation_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"policy_id" uuid NOT NULL,
	"step_order" integer NOT NULL,
	"delay_minutes" integer DEFAULT 10 NOT NULL,
	"target_type" "escalation_target_type" NOT NULL,
	"target_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "integration_sync_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"integration_id" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"created_count" integer DEFAULT 0 NOT NULL,
	"updated_count" integer DEFAULT 0 NOT NULL,
	"retired_count" integer DEFAULT 0 NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "integrations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" "integration_type" NOT NULL,
	"name" text NOT NULL,
	"base_url" text NOT NULL,
	"credential_enc" "bytea" NOT NULL,
	"sync_cron" text DEFAULT '*/15 * * * *' NOT NULL,
	"last_synced_at" timestamp with time zone,
	"last_status" text,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "network_devices" (
	"asset_id" uuid PRIMARY KEY NOT NULL,
	"vendor" "network_vendor" DEFAULT 'cisco_ios' NOT NULL,
	"ssh_host" text NOT NULL,
	"ssh_port" integer DEFAULT 22 NOT NULL,
	"credential_enc" "bytea" NOT NULL,
	"host_key_fingerprint" text,
	"backup_cron" text DEFAULT '0 3 * * *' NOT NULL,
	"last_backup_at" timestamp with time zone,
	"last_backup_status" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oncall_overrides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"schedule_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"reason" text
);
--> statement-breakpoint
CREATE TABLE "oncall_participants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"schedule_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oncall_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"timezone" text DEFAULT 'Asia/Jakarta' NOT NULL,
	"rotation_type" "rotation_type" DEFAULT 'weekly' NOT NULL,
	"handoff_time" text DEFAULT '09:00' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "service_components" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"service_id" uuid NOT NULL,
	"asset_id" uuid,
	"monitor_id" uuid,
	"subnet_id" uuid,
	"role" text DEFAULT 'app' NOT NULL,
	"criticality" "component_criticality" DEFAULT 'hard' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "service_dependencies" (
	"service_id" uuid NOT NULL,
	"depends_on_service_id" uuid NOT NULL,
	CONSTRAINT "service_dependencies_service_id_depends_on_service_id_pk" PRIMARY KEY("service_id","depends_on_service_id")
);
--> statement-breakpoint
CREATE TABLE "services" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"tier" "service_tier" DEFAULT 'tier2' NOT NULL,
	"owner_user_id" uuid,
	"status_page_visible" boolean DEFAULT false NOT NULL,
	"current_state" "service_state" DEFAULT 'unknown' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "status_updates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"incident_id" uuid,
	"service_id" uuid,
	"kind" "status_update_kind" DEFAULT 'investigating' NOT NULL,
	"message" text NOT NULL,
	"published_by" uuid,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_notification_prefs" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"telegram_chat_id_enc" "bytea",
	"phone_enc" "bytea",
	"email_override" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "os_product_slug" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "os_cycle" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "external_source" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "alerts" ADD COLUMN "escalation_policy_id" uuid;--> statement-breakpoint
ALTER TABLE "alerts" ADD COLUMN "escalation_step" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "alerts" ADD COLUMN "next_escalation_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notification_log" ADD COLUMN "escalation_step" integer;--> statement-breakpoint
ALTER TABLE "action_items" ADD CONSTRAINT "action_items_postmortem_id_postmortems_id_fk" FOREIGN KEY ("postmortem_id") REFERENCES "public"."postmortems"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_items" ADD CONSTRAINT "action_items_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_items" ADD CONSTRAINT "action_items_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capacity_forecasts" ADD CONSTRAINT "capacity_forecasts_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_assets" ADD CONSTRAINT "change_assets_change_id_changes_id_fk" FOREIGN KEY ("change_id") REFERENCES "public"."changes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_assets" ADD CONSTRAINT "change_assets_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changes" ADD CONSTRAINT "changes_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changes" ADD CONSTRAINT "changes_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changes" ADD CONSTRAINT "changes_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cron_monitors" ADD CONSTRAINT "cron_monitors_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cron_runs" ADD CONSTRAINT "cron_runs_monitor_id_cron_monitors_id_fk" FOREIGN KEY ("monitor_id") REFERENCES "public"."cron_monitors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eol_cycles" ADD CONSTRAINT "eol_cycles_product_id_eol_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."eol_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lifecycle_findings" ADD CONSTRAINT "lifecycle_findings_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lifecycle_findings" ADD CONSTRAINT "lifecycle_findings_accepted_by_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "postmortems" ADD CONSTRAINT "postmortems_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "postmortems" ADD CONSTRAINT "postmortems_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "config_snapshots" ADD CONSTRAINT "config_snapshots_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovered_hosts" ADD CONSTRAINT "discovered_hosts_scan_id_discovery_scans_id_fk" FOREIGN KEY ("scan_id") REFERENCES "public"."discovery_scans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovered_hosts" ADD CONSTRAINT "discovered_hosts_subnet_id_subnets_id_fk" FOREIGN KEY ("subnet_id") REFERENCES "public"."subnets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovered_hosts" ADD CONSTRAINT "discovered_hosts_matched_asset_id_assets_id_fk" FOREIGN KEY ("matched_asset_id") REFERENCES "public"."assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_scans" ADD CONSTRAINT "discovery_scans_subnet_id_subnets_id_fk" FOREIGN KEY ("subnet_id") REFERENCES "public"."subnets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "escalation_steps" ADD CONSTRAINT "escalation_steps_policy_id_escalation_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."escalation_policies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_sync_log" ADD CONSTRAINT "integration_sync_log_integration_id_integrations_id_fk" FOREIGN KEY ("integration_id") REFERENCES "public"."integrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "network_devices" ADD CONSTRAINT "network_devices_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oncall_overrides" ADD CONSTRAINT "oncall_overrides_schedule_id_oncall_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."oncall_schedules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oncall_overrides" ADD CONSTRAINT "oncall_overrides_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oncall_participants" ADD CONSTRAINT "oncall_participants_schedule_id_oncall_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."oncall_schedules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oncall_participants" ADD CONSTRAINT "oncall_participants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_components" ADD CONSTRAINT "service_components_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_components" ADD CONSTRAINT "service_components_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_components" ADD CONSTRAINT "service_components_monitor_id_monitors_id_fk" FOREIGN KEY ("monitor_id") REFERENCES "public"."monitors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_components" ADD CONSTRAINT "service_components_subnet_id_subnets_id_fk" FOREIGN KEY ("subnet_id") REFERENCES "public"."subnets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_dependencies" ADD CONSTRAINT "service_dependencies_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_dependencies" ADD CONSTRAINT "service_dependencies_depends_on_service_id_services_id_fk" FOREIGN KEY ("depends_on_service_id") REFERENCES "public"."services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "services" ADD CONSTRAINT "services_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_updates" ADD CONSTRAINT "status_updates_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_updates" ADD CONSTRAINT "status_updates_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_updates" ADD CONSTRAINT "status_updates_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_notification_prefs" ADD CONSTRAINT "user_notification_prefs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "action_items_owner_status_idx" ON "action_items" USING btree ("owner_id","status");--> statement-breakpoint
CREATE INDEX "changes_status_idx" ON "changes" USING btree ("status");--> statement-breakpoint
CREATE INDEX "cron_runs_monitor_idx" ON "cron_runs" USING btree ("monitor_id","reported_at");--> statement-breakpoint
CREATE INDEX "lifecycle_findings_asset_idx" ON "lifecycle_findings" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "config_snapshots_asset_captured_idx" ON "config_snapshots" USING btree ("asset_id","captured_at");--> statement-breakpoint
CREATE INDEX "discovered_hosts_subnet_ip_idx" ON "discovered_hosts" USING btree ("subnet_id","ip_address");--> statement-breakpoint
CREATE INDEX "escalation_steps_policy_idx" ON "escalation_steps" USING btree ("policy_id","step_order");--> statement-breakpoint
CREATE INDEX "integration_sync_log_int_idx" ON "integration_sync_log" USING btree ("integration_id","started_at");--> statement-breakpoint
CREATE INDEX "oncall_overrides_sched_idx" ON "oncall_overrides" USING btree ("schedule_id","starts_at","ends_at");--> statement-breakpoint
CREATE INDEX "oncall_participants_sched_idx" ON "oncall_participants" USING btree ("schedule_id","position");--> statement-breakpoint
CREATE INDEX "service_components_service_idx" ON "service_components" USING btree ("service_id");--> statement-breakpoint
CREATE INDEX "status_updates_published_idx" ON "status_updates" USING btree ("published_at");--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_external_source_id_uniq" UNIQUE("external_source","external_id");