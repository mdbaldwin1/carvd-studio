CREATE TABLE "admin_audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" text NOT NULL,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" uuid NOT NULL,
	"request_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"idempotency_hash" text NOT NULL,
	"payload_hash" text NOT NULL,
	"result_id" uuid NOT NULL,
	"metadata" jsonb NOT NULL,
	CONSTRAINT "admin_audit_idempotency" UNIQUE("actor_id","action","target_type","target_id","idempotency_hash"),
	CONSTRAINT "admin_audit_hashes" CHECK ("admin_audit_events"."idempotency_hash" ~ '^[a-f0-9]{64}$' and "admin_audit_events"."payload_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "admin_audit_metadata" CHECK ((
    ("admin_audit_events"."action" = 'license.issue' and "admin_audit_events"."target_type" = 'customer'
      and jsonb_typeof("admin_audit_events"."metadata"->'activationLimit') = 'number'
      and ("admin_audit_events"."metadata"->>'activationLimit') ~ '^[1-9][0-9]{0,9}$'
      and "admin_audit_events"."metadata" = jsonb_build_object('licenseId', "admin_audit_events"."result_id", 'activationLimit', "admin_audit_events"."metadata"->'activationLimit'))
    or ("admin_audit_events"."action" = 'license.replace' and "admin_audit_events"."target_type" = 'license'
      and "admin_audit_events"."metadata" = jsonb_build_object('successorLicenseId', "admin_audit_events"."result_id", 'offlineCertificatesRemainValid', true))
  ) is true)
);
--> statement-breakpoint
ALTER TABLE "licenses" ADD COLUMN "key_format_version" integer;--> statement-breakpoint
ALTER TABLE "licenses" ADD COLUMN "replaced_by_license_id" uuid;--> statement-breakpoint
ALTER TABLE "licenses" ADD CONSTRAINT "licenses_replaced_by_license_id_licenses_id_fk" FOREIGN KEY ("replaced_by_license_id") REFERENCES "public"."licenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licenses" ADD CONSTRAINT "licenses_replaced_by_license_id_unique" UNIQUE("replaced_by_license_id");--> statement-breakpoint
ALTER TABLE "licenses" ADD CONSTRAINT "license_replaced_status" CHECK ("licenses"."replaced_by_license_id" is null or ("licenses"."replaced_by_license_id" <> "licenses"."id" and "licenses"."status" = 'revoked'));
--> statement-breakpoint
CREATE FUNCTION reject_admin_audit_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit_is_append_only';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER admin_audit_append_only BEFORE UPDATE OR DELETE OR TRUNCATE
ON admin_audit_events FOR EACH STATEMENT EXECUTE FUNCTION reject_admin_audit_change();
