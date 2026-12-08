CREATE TABLE "admin_command_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" text NOT NULL,
	"action" text NOT NULL,
	"target_scope" text,
	"attempted_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "licenses" ADD COLUMN "key_suffix_safe" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "admin_attempt_actor_window" ON "admin_command_attempts" USING btree ("actor_id","action","attempted_at");--> statement-breakpoint
CREATE INDEX "admin_attempt_target_window" ON "admin_command_attempts" USING btree ("target_scope","action","attempted_at") WHERE "admin_command_attempts"."target_scope" is not null;--> statement-breakpoint
CREATE INDEX "admin_attempt_expiry" ON "admin_command_attempts" USING btree ("attempted_at");
--> statement-breakpoint
-- Version 1 native keys have a fixed format longer than their suffix. An authenticated
-- manifest replay certifies imported suffixes for rows that predate this marker.
UPDATE "licenses" SET "key_suffix_safe" = true WHERE "key_format_version" = 1;
