CREATE TABLE "legacy_activation_releases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"license_id" uuid NOT NULL,
	"legacy_instance_id" text NOT NULL,
	"released_at" timestamp with time zone NOT NULL,
	CONSTRAINT "legacy_activation_release_identity" UNIQUE("license_id","legacy_instance_id")
);
--> statement-breakpoint
ALTER TABLE "legacy_activation_releases" ADD CONSTRAINT "legacy_activation_releases_license_id_licenses_id_fk" FOREIGN KEY ("license_id") REFERENCES "public"."licenses"("id") ON DELETE no action ON UPDATE no action;
