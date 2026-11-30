CREATE TABLE "delivery_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"license_id" uuid NOT NULL,
	"recipient_hash" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"message_id" text,
	CONSTRAINT "delivery_status" CHECK ("delivery_outbox"."status" in ('pending','leased','sent','failed')),
	CONSTRAINT "delivery_lease" CHECK (("delivery_outbox"."status"='leased')=("delivery_outbox"."lease_id" is not null)),
	CONSTRAINT "delivery_terminal" CHECK (("delivery_outbox"."status" in ('sent','failed'))=("delivery_outbox"."finished_at" is not null)),
	CONSTRAINT "delivery_attempts" CHECK ("delivery_outbox"."attempts" between 0 and 8),
	CONSTRAINT "delivery_recipient_hash" CHECK ("delivery_outbox"."recipient_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "delivery_outbox" ADD CONSTRAINT "delivery_outbox_license_id_licenses_id_fk" FOREIGN KEY ("license_id") REFERENCES "public"."licenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delivery_due" ON "delivery_outbox" USING btree ("available_at","id") WHERE "delivery_outbox"."status" in ('pending','leased');