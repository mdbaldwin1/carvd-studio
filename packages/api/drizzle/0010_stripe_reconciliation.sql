ALTER TABLE "stripe_purchase_intents" ADD COLUMN "offer_unit_amount" integer;--> statement-breakpoint
ALTER TABLE "stripe_purchase_intents" ADD COLUMN "offer_currency" text;--> statement-breakpoint
ALTER TABLE "stripe_purchase_intents" ADD COLUMN "adjustment_version" integer DEFAULT 0 NOT NULL;