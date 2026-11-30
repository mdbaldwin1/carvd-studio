CREATE TABLE "stripe_checkout_limits" (
	"scope" text PRIMARY KEY NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"attempts" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stripe_disputes" (
	"id" text PRIMARY KEY NOT NULL,
	"intent_id" uuid NOT NULL,
	"state" text NOT NULL,
	CONSTRAINT "stripe_dispute_state" CHECK ("stripe_disputes"."state" in ('open','won','lost','warning_closed'))
);
--> statement-breakpoint
CREATE TABLE "stripe_purchase_intents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"idempotency_hash" text NOT NULL,
	"request_hash" text NOT NULL,
	"attribution_id" uuid,
	"offer_price" text NOT NULL,
	"offer_product" text NOT NULL,
	"site_origin" text NOT NULL,
	"session_id" text,
	"payment_id" text,
	"purchase_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"currency" text,
	"net_amount" integer,
	"total_amount" integer,
	"fully_refunded_at" timestamp with time zone,
	"refunded_amount" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stripe_purchase_intents_idempotency_hash_unique" UNIQUE("idempotency_hash"),
	CONSTRAINT "stripe_purchase_intents_session_id_unique" UNIQUE("session_id"),
	CONSTRAINT "stripe_purchase_intents_payment_id_unique" UNIQUE("payment_id"),
	CONSTRAINT "stripe_purchase_intents_purchase_id_unique" UNIQUE("purchase_id"),
	CONSTRAINT "stripe_intent_state" CHECK ("stripe_purchase_intents"."status" in ('pending','failed','fulfilled')),
	CONSTRAINT "stripe_intent_amounts" CHECK ("stripe_purchase_intents"."refunded_amount" >= 0 and "stripe_purchase_intents"."net_amount" >= 0 and "stripe_purchase_intents"."total_amount" >= "stripe_purchase_intents"."refunded_amount")
);
--> statement-breakpoint
ALTER TABLE "stripe_disputes" ADD CONSTRAINT "stripe_disputes_intent_id_stripe_purchase_intents_id_fk" FOREIGN KEY ("intent_id") REFERENCES "public"."stripe_purchase_intents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_purchase_intents" ADD CONSTRAINT "stripe_purchase_intents_purchase_id_purchases_id_fk" FOREIGN KEY ("purchase_id") REFERENCES "public"."purchases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stripe_checkout_limit_expiry" ON "stripe_checkout_limits" USING btree ("window_start");--> statement-breakpoint
CREATE INDEX "stripe_dispute_intent" ON "stripe_disputes" USING btree ("intent_id");