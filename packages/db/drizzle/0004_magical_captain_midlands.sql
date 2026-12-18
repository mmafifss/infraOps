CREATE TYPE "public"."firewall_rule_action" AS ENUM('created', 'extended', 'approved', 'closed', 'edited');--> statement-breakpoint
CREATE TYPE "public"."firewall_rule_status" AS ENUM('active', 'review_due', 'expired', 'closed');--> statement-breakpoint
CREATE TYPE "public"."log_event_type" AS ENUM('http_5xx', 'http_4xx_burst', 'brute_force', 'port_scan', 'other');--> statement-breakpoint
CREATE TYPE "public"."log_group_by" AS ENUM('asset', 'source_ip');--> statement-breakpoint
CREATE TYPE "public"."log_source" AS ENUM('nginx', 'apache', 'ssh', 'firewall', 'syslog', 'other');--> statement-breakpoint
CREATE TABLE "firewall_rule_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_id" uuid NOT NULL,
	"action" "firewall_rule_action" NOT NULL,
	"actor_id" uuid,
	"note" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "firewall_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"port_start" integer NOT NULL,
	"port_end" integer NOT NULL,
	"protocol" text DEFAULT 'tcp' NOT NULL,
	"direction" text DEFAULT 'inbound' NOT NULL,
	"source_cidr" "cidr" NOT NULL,
	"service_name" text NOT NULL,
	"owner_user_id" uuid,
	"justification" text NOT NULL,
	"is_temporary" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"review_due_date" timestamp with time zone,
	"status" "firewall_rule_status" DEFAULT 'active' NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "log_events" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid,
	"source" "log_source" DEFAULT 'other' NOT NULL,
	"level" text DEFAULT 'info' NOT NULL,
	"event_type" "log_event_type" DEFAULT 'other' NOT NULL,
	"source_ip" "inet",
	"dest_port" integer,
	"status_code" integer,
	"message" text NOT NULL,
	"dedup_hash" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "log_events_id_occurred_at_pk" PRIMARY KEY("id","occurred_at")
) PARTITION BY RANGE ("occurred_at");
--> statement-breakpoint
CREATE TABLE "log_events_default" PARTITION OF "log_events" DEFAULT;
--> statement-breakpoint
CREATE TABLE "log_hourly_stats" (
	"asset_id" uuid NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"event_type" "log_event_type" NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"distinct_ips" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "log_hourly_stats_asset_id_hour_event_type_pk" PRIMARY KEY("asset_id","hour","event_type")
);
--> statement-breakpoint
CREATE TABLE "log_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"event_type" "log_event_type" NOT NULL,
	"window_seconds" integer NOT NULL,
	"threshold" integer NOT NULL,
	"group_by" "log_group_by" DEFAULT 'source_ip' NOT NULL,
	"severity" "alert_severity" DEFAULT 'warning' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "firewall_rule_history" ADD CONSTRAINT "firewall_rule_history_rule_id_firewall_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."firewall_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "firewall_rule_history" ADD CONSTRAINT "firewall_rule_history_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "firewall_rules" ADD CONSTRAINT "firewall_rules_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "firewall_rules" ADD CONSTRAINT "firewall_rules_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "firewall_rules" ADD CONSTRAINT "firewall_rules_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_events" ADD CONSTRAINT "log_events_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_hourly_stats" ADD CONSTRAINT "log_hourly_stats_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "firewall_rule_history_rule_idx" ON "firewall_rule_history" USING btree ("rule_id","at");--> statement-breakpoint
CREATE INDEX "firewall_rules_asset_idx" ON "firewall_rules" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "firewall_rules_status_due_idx" ON "firewall_rules" USING btree ("status","review_due_date");--> statement-breakpoint
CREATE INDEX "log_events_asset_occurred_idx" ON "log_events" USING btree ("asset_id","occurred_at");--> statement-breakpoint
CREATE INDEX "log_events_type_ip_idx" ON "log_events" USING btree ("event_type","source_ip","occurred_at");--> statement-breakpoint
CREATE INDEX "log_events_dedup_idx" ON "log_events" USING btree ("dedup_hash");