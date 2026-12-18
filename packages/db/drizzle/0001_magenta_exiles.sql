CREATE TYPE "public"."asset_status" AS ENUM('active', 'maintenance', 'spare', 'retired');--> statement-breakpoint
CREATE TYPE "public"."asset_type" AS ENUM('server', 'vm', 'router', 'switch', 'firewall', 'nas', 'workstation', 'printer', 'other');--> statement-breakpoint
CREATE TYPE "public"."ip_status" AS ENUM('used', 'reserved', 'available');--> statement-breakpoint
CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq_num" serial NOT NULL,
	"hostname" text NOT NULL,
	"asset_tag" text NOT NULL,
	"type" "asset_type" DEFAULT 'server' NOT NULL,
	"os" text,
	"location" text,
	"owner_user_id" uuid,
	"vendor" text,
	"serial_number" text,
	"warranty_expiry" timestamp with time zone,
	"status" "asset_status" DEFAULT 'active' NOT NULL,
	"notes" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assets_asset_tag_unique" UNIQUE("asset_tag")
);
--> statement-breakpoint
CREATE TABLE "ip_addresses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subnet_id" uuid NOT NULL,
	"asset_id" uuid,
	"ip_address" "inet" NOT NULL,
	"status" "ip_status" DEFAULT 'used' NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ip_addresses_subnet_ip_unique" UNIQUE("subnet_id","ip_address")
);
--> statement-breakpoint
CREATE TABLE "subnets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"cidr" "cidr" NOT NULL,
	"vlan_id" integer,
	"site" text DEFAULT 'default' NOT NULL,
	"gateway" "inet",
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subnets_cidr_site_unique" UNIQUE("cidr","site")
);
--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ip_addresses" ADD CONSTRAINT "ip_addresses_subnet_id_subnets_id_fk" FOREIGN KEY ("subnet_id") REFERENCES "public"."subnets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ip_addresses" ADD CONSTRAINT "ip_addresses_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assets_hostname_idx" ON "assets" USING btree ("hostname");--> statement-breakpoint
CREATE INDEX "assets_status_idx" ON "assets" USING btree ("status");--> statement-breakpoint
CREATE INDEX "ip_addresses_asset_id_idx" ON "ip_addresses" USING btree ("asset_id");