CREATE TABLE "certificate_issuances" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "activation_id" uuid NOT NULL,
  "issued_at" timestamp with time zone NOT NULL,
  CONSTRAINT "certificate_issuances_activation_id_activations_id_fk" FOREIGN KEY ("activation_id") REFERENCES "activations" ("id")
);
--> statement-breakpoint
CREATE INDEX "certificate_issuance_activation" ON "certificate_issuances" ("activation_id");
--> statement-breakpoint
CREATE INDEX "certificate_issuance_time" ON "certificate_issuances" ("issued_at","id");
--> statement-breakpoint
CREATE INDEX "admin_audit_time" ON "admin_audit_events" ("created_at","id");
