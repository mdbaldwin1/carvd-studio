ALTER TABLE "admin_audit_events" DROP CONSTRAINT "admin_audit_metadata";--> statement-breakpoint
ALTER TABLE "licenses" ADD COLUMN "admin_revoked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "licenses" ADD COLUMN "admin_activation_limit" integer;--> statement-breakpoint
ALTER TABLE "admin_audit_events" ADD CONSTRAINT "admin_audit_metadata" CHECK ((
    ("admin_audit_events"."action" = 'license.issue' and "admin_audit_events"."target_type" = 'customer'
      and jsonb_typeof("admin_audit_events"."metadata"->'activationLimit') = 'number'
      and ("admin_audit_events"."metadata"->>'activationLimit') ~ '^[1-9][0-9]{0,9}$'
      and "admin_audit_events"."metadata" = jsonb_build_object('licenseId', "admin_audit_events"."result_id", 'activationLimit', "admin_audit_events"."metadata"->'activationLimit'))
    or ("admin_audit_events"."action" = 'license.replace' and "admin_audit_events"."target_type" = 'license'
      and "admin_audit_events"."metadata" = jsonb_build_object('successorLicenseId', "admin_audit_events"."result_id", 'offlineCertificatesRemainValid', true))
    or ("admin_audit_events"."action" = 'license.limit' and "admin_audit_events"."target_type" = 'license' and "admin_audit_events"."result_id" = "admin_audit_events"."target_id"
      and jsonb_typeof("admin_audit_events"."metadata"->'activationLimit') = 'number'
      and ("admin_audit_events"."metadata"->>'activationLimit') ~ '^[1-9][0-9]{0,9}$'
      and "admin_audit_events"."metadata" = jsonb_build_object('activationLimit', "admin_audit_events"."metadata"->'activationLimit'))
    or ("admin_audit_events"."action" in ('license.reveal','license.revoke') and "admin_audit_events"."target_type" = 'license' and "admin_audit_events"."result_id" = "admin_audit_events"."target_id" and "admin_audit_events"."metadata" = '{}'::jsonb)
    or ("admin_audit_events"."action" = 'customer.reveal-email' and "admin_audit_events"."target_type" = 'customer' and "admin_audit_events"."result_id" = "admin_audit_events"."target_id" and "admin_audit_events"."metadata" = '{}'::jsonb)
    or ("admin_audit_events"."action" = 'device.deactivate' and "admin_audit_events"."target_type" = 'device' and "admin_audit_events"."result_id" = "admin_audit_events"."target_id" and "admin_audit_events"."metadata" = '{}'::jsonb)
    or ("admin_audit_events"."action" = 'affiliate.invite' and "admin_audit_events"."target_type" = 'affiliate_invitation' and "admin_audit_events"."result_id" = "admin_audit_events"."target_id" and "admin_audit_events"."metadata" = '{}'::jsonb)
    or ("admin_audit_events"."action" = 'license.resend' and "admin_audit_events"."target_type" = 'license' and "admin_audit_events"."metadata" = '{}'::jsonb)
  ) is true);--> statement-breakpoint
ALTER TABLE "licenses" ADD CONSTRAINT "license_admin_overrides" CHECK (("licenses"."admin_revoked_at" is null or "licenses"."status" = 'revoked') and ("licenses"."admin_activation_limit" is null or "licenses"."admin_activation_limit" = "licenses"."activation_limit"));