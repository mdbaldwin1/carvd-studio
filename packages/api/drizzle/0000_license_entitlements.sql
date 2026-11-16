CREATE TYPE "public"."billing_type" AS ENUM('perpetual', 'subscription');--> statement-breakpoint
CREATE TYPE "public"."entitlement_source" AS ENUM('purchase', 'subscription', 'manual');--> statement-breakpoint
CREATE TYPE "public"."entitlement_status" AS ENUM('active', 'suspended', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."license_status" AS ENUM('active', 'disabled', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."commerce_provider" AS ENUM('lemonsqueezy', 'stripe', 'manual');--> statement-breakpoint
CREATE TYPE "public"."purchase_status" AS ENUM('paid', 'refunded', 'disputed', 'void');--> statement-breakpoint
CREATE TABLE "activations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"license_id" uuid NOT NULL,
	"device_id_hash" text NOT NULL,
	"device_name" text NOT NULL,
	"legacy_instance_id" text,
	"activated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deactivated_at" timestamp with time zone,
	"carvd_activated_at" timestamp with time zone,
	CONSTRAINT "activation_legacy_instance" UNIQUE("license_id","legacy_instance_id"),
	CONSTRAINT "activation_device_hash" CHECK ("activations"."device_id_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email_hash" text NOT NULL,
	"display_name" text NOT NULL,
	"stripe_customer_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_stripe_customer_id_unique" UNIQUE("stripe_customer_id"),
	CONSTRAINT "customer_email_hash" CHECK ("customers"."email_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "entitlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"code" text NOT NULL,
	"source_type" "entitlement_source" NOT NULL,
	"source_id" uuid NOT NULL,
	"status" "entitlement_status" NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	CONSTRAINT "entitlement_source_grant" UNIQUE("code","source_type","source_id"),
	CONSTRAINT "entitlement_dates" CHECK ("entitlements"."ends_at" is null or "entitlements"."starts_at" is null or "entitlements"."ends_at" > "entitlements"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "licenses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"entitlement_id" uuid NOT NULL,
	"key_hmac" text NOT NULL,
	"key_last_four" text NOT NULL,
	"activation_limit" integer NOT NULL,
	"status" "license_status" NOT NULL,
	"source" "commerce_provider" NOT NULL,
	"source_license_id" text,
	"source_updated_at" timestamp(6) with time zone,
	"migration_replacement_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "licenses_key_hmac_unique" UNIQUE("key_hmac"),
	CONSTRAINT "license_source_id" UNIQUE("source","source_license_id"),
	CONSTRAINT "license_key_hmac" CHECK ("licenses"."key_hmac" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "license_key_suffix" CHECK (length("licenses"."key_last_four") <= 4),
	CONSTRAINT "license_activation_limit" CHECK ("licenses"."activation_limit" > 0)
);
--> statement-breakpoint
CREATE TABLE "plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"code" text NOT NULL,
	"billing_type" "billing_type" NOT NULL,
	CONSTRAINT "plans_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "products_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "provider_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" "commerce_provider" NOT NULL,
	"event_fingerprint" text NOT NULL,
	"event_type" text NOT NULL,
	"resource_id" text NOT NULL,
	"payload_sha256" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "provider_event_fingerprint" UNIQUE("provider","event_fingerprint"),
	CONSTRAINT "provider_payload_hash" CHECK ("provider_events"."payload_sha256" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "purchases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"provider" "commerce_provider" NOT NULL,
	"provider_order_id" text NOT NULL,
	"status" "purchase_status" NOT NULL,
	"purchased_at" timestamp with time zone NOT NULL,
	"refunded_at" timestamp with time zone,
	CONSTRAINT "purchase_provider_order" UNIQUE("provider","provider_order_id")
);
--> statement-breakpoint
ALTER TABLE "activations" ADD CONSTRAINT "activations_license_id_licenses_id_fk" FOREIGN KEY ("license_id") REFERENCES "public"."licenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entitlements" ADD CONSTRAINT "entitlements_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licenses" ADD CONSTRAINT "licenses_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licenses" ADD CONSTRAINT "licenses_entitlement_id_entitlements_id_fk" FOREIGN KEY ("entitlement_id") REFERENCES "public"."entitlements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "active_license_device" ON "activations" USING btree ("license_id","device_id_hash") WHERE "activations"."deactivated_at" is null;--> statement-breakpoint
CREATE INDEX "activation_license" ON "activations" USING btree ("license_id");--> statement-breakpoint
CREATE INDEX "entitlement_customer_code" ON "entitlements" USING btree ("customer_id","code");
