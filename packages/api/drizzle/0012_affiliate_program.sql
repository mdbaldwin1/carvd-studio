CREATE TABLE "affiliate_acceptances" (
	"affiliate_id" uuid NOT NULL,
	"version" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "affiliate_acceptance_version" UNIQUE("affiliate_id","version")
);
--> statement-breakpoint
CREATE TABLE "affiliate_allocations" (
	"entry_id" uuid PRIMARY KEY NOT NULL,
	"payout_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "affiliate_approvals" (
	"entry_id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "affiliate_clicks" (
	"affiliate_id" uuid NOT NULL,
	"day" text NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "affiliate_click_day" UNIQUE("affiliate_id","day")
);
--> statement-breakpoint
CREATE TABLE "affiliate_coupons" (
	"bound_at" timestamp with time zone DEFAULT now() NOT NULL,
	"coupon" text PRIMARY KEY NOT NULL,
	"affiliate_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "affiliate_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"purchase_id" uuid,
	"kind" text NOT NULL,
	"currency" text NOT NULL,
	"amount" bigint NOT NULL,
	"reason" text,
	"reference" text,
	"payout_method" text,
	"paid_on" date,
	"matures_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "affiliate_payout_fields" CHECK (case when "affiliate_entries"."kind"='payout' then "affiliate_entries"."paid_on" is not null and "affiliate_entries"."payout_method" is not null and "affiliate_entries"."payout_method" in ('bank_transfer','check','payment_service','other') and "affiliate_entries"."reference" ~ '^batch-[a-zA-Z0-9_-]{1,48}$' else "affiliate_entries"."paid_on" is null and "affiliate_entries"."payout_method" is null end),
	CONSTRAINT "affiliate_entry_currency" CHECK ("affiliate_entries"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "affiliate_entry_contract" CHECK (("affiliate_entries"."kind"='earned' and "affiliate_entries"."amount">0 and "affiliate_entries"."purchase_id" is not null and "affiliate_entries"."reason" is null and "affiliate_entries"."reference" is null)
    or ("affiliate_entries"."kind"='refund_adjustment' and "affiliate_entries"."amount"<>0 and "affiliate_entries"."purchase_id" is not null and "affiliate_entries"."reason" is null and "affiliate_entries"."reference" is null)
    or ("affiliate_entries"."kind"='manual_adjustment' and "affiliate_entries"."amount"<>0 and "affiliate_entries"."purchase_id" is null and "affiliate_entries"."reason" in ('rounding_correction','sale_correction','payout_correction','contract_correction') and "affiliate_entries"."reason" is not null and "affiliate_entries"."reference" is null)
    or ("affiliate_entries"."kind"='payout' and "affiliate_entries"."amount"<0 and "affiliate_entries"."purchase_id" is null and "affiliate_entries"."reason" is null and "affiliate_entries"."reference" is not null))
);
--> statement-breakpoint
CREATE TABLE "affiliate_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email_hash" text NOT NULL,
	"claim_hash" text,
	"version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "affiliate_members" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"version" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"offered_version" text,
	"code" text,
	"note" text,
	"complimentary_license_id" uuid,
	CONSTRAINT "affiliate_members_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "affiliate_members_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "affiliate_reviews" (
	"purchase_id" uuid PRIMARY KEY NOT NULL,
	"decision" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "affiliate_review_decision" CHECK ("affiliate_reviews"."decision" in ('approve','decline'))
);
--> statement-breakpoint
CREATE TABLE "affiliate_sales" (
	"purchase_id" uuid PRIMARY KEY NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"version" text NOT NULL,
	"rate_bps" integer NOT NULL,
	"window_days" integer NOT NULL,
	"hold_days" integer NOT NULL,
	"basis" text NOT NULL,
	"currency" text NOT NULL,
	"exponent" integer NOT NULL,
	"net" bigint NOT NULL,
	"total" bigint NOT NULL,
	"evidence" text NOT NULL,
	"eligibility" text NOT NULL,
	"matures_at" timestamp with time zone NOT NULL,
	CONSTRAINT "affiliate_sale_snapshot" CHECK ("affiliate_sales"."currency" ~ '^[A-Z]{3}$' and "affiliate_sales"."exponent" between 0 and 3 and "affiliate_sales"."net" between 0 and "affiliate_sales"."total" and "affiliate_sales"."total">0 and "affiliate_sales"."evidence" in ('click','coupon') and "affiliate_sales"."eligibility" in ('self_review','eligible'))
);
--> statement-breakpoint
CREATE TABLE "affiliate_terms" (
	"version" text PRIMARY KEY NOT NULL,
	"agreement" text NOT NULL,
	"disclosure" text NOT NULL,
	"rate_bps" integer NOT NULL,
	"window_days" integer NOT NULL,
	"hold_days" integer NOT NULL,
	"basis" text NOT NULL,
	CONSTRAINT "affiliate_terms_bounds" CHECK ("affiliate_terms"."rate_bps" between 0 and 10000 and "affiliate_terms"."window_days" between 1 and 365 and "affiliate_terms"."hold_days" between 0 and 365)
);
--> statement-breakpoint
CREATE TABLE "affiliate_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "affiliate_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "customer_accounts" (
	"user_id" text PRIMARY KEY NOT NULL,
	"customer_id" uuid NOT NULL,
	CONSTRAINT "customer_accounts_customer_id_unique" UNIQUE("customer_id")
);
--> statement-breakpoint
ALTER TABLE "admin_audit_events" DROP CONSTRAINT "admin_audit_metadata";--> statement-breakpoint
ALTER TABLE "stripe_purchase_intents" ADD COLUMN "allow_promotion_codes" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "affiliate_acceptances" ADD CONSTRAINT "affiliate_acceptances_affiliate_id_affiliate_members_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_acceptances" ADD CONSTRAINT "affiliate_acceptances_version_affiliate_terms_version_fk" FOREIGN KEY ("version") REFERENCES "public"."affiliate_terms"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_allocations" ADD CONSTRAINT "affiliate_allocations_entry_id_affiliate_approvals_entry_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."affiliate_approvals"("entry_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_allocations" ADD CONSTRAINT "affiliate_allocations_payout_id_affiliate_entries_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."affiliate_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_approvals" ADD CONSTRAINT "affiliate_approvals_entry_id_affiliate_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."affiliate_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_clicks" ADD CONSTRAINT "affiliate_clicks_affiliate_id_affiliate_members_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_coupons" ADD CONSTRAINT "affiliate_coupons_affiliate_id_affiliate_members_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_entries" ADD CONSTRAINT "affiliate_entries_affiliate_id_affiliate_members_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_entries" ADD CONSTRAINT "affiliate_entries_purchase_id_affiliate_sales_purchase_id_fk" FOREIGN KEY ("purchase_id") REFERENCES "public"."affiliate_sales"("purchase_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_invitations" ADD CONSTRAINT "affiliate_invitations_version_affiliate_terms_version_fk" FOREIGN KEY ("version") REFERENCES "public"."affiliate_terms"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_members" ADD CONSTRAINT "affiliate_members_id_affiliate_invitations_id_fk" FOREIGN KEY ("id") REFERENCES "public"."affiliate_invitations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_members" ADD CONSTRAINT "affiliate_members_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_members" ADD CONSTRAINT "affiliate_members_version_affiliate_terms_version_fk" FOREIGN KEY ("version") REFERENCES "public"."affiliate_terms"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_members" ADD CONSTRAINT "affiliate_members_offered_version_affiliate_terms_version_fk" FOREIGN KEY ("offered_version") REFERENCES "public"."affiliate_terms"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_members" ADD CONSTRAINT "affiliate_members_complimentary_license_id_licenses_id_fk" FOREIGN KEY ("complimentary_license_id") REFERENCES "public"."licenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_reviews" ADD CONSTRAINT "affiliate_reviews_purchase_id_affiliate_sales_purchase_id_fk" FOREIGN KEY ("purchase_id") REFERENCES "public"."affiliate_sales"("purchase_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_sales" ADD CONSTRAINT "affiliate_sales_purchase_id_purchases_id_fk" FOREIGN KEY ("purchase_id") REFERENCES "public"."purchases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_sales" ADD CONSTRAINT "affiliate_sales_affiliate_id_affiliate_members_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_sales" ADD CONSTRAINT "affiliate_sales_version_affiliate_terms_version_fk" FOREIGN KEY ("version") REFERENCES "public"."affiliate_terms"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_tokens" ADD CONSTRAINT "affiliate_tokens_affiliate_id_affiliate_members_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_accounts" ADD CONSTRAINT "customer_accounts_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_accounts" ADD CONSTRAINT "customer_accounts_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "affiliate_entry_member" ON "affiliate_entries" USING btree ("affiliate_id","currency");--> statement-breakpoint
CREATE INDEX "affiliate_entry_purchase" ON "affiliate_entries" USING btree ("purchase_id");--> statement-breakpoint
CREATE UNIQUE INDEX "affiliate_earned_purchase" ON "affiliate_entries" USING btree ("purchase_id") WHERE "affiliate_entries"."kind"='earned';--> statement-breakpoint
CREATE UNIQUE INDEX "affiliate_batch_reference" ON "affiliate_entries" USING btree ("affiliate_id","currency","reference") WHERE "affiliate_entries"."kind"='payout';--> statement-breakpoint
CREATE INDEX "affiliate_sale_member" ON "affiliate_sales" USING btree ("affiliate_id");--> statement-breakpoint
CREATE INDEX "affiliate_token_expiry" ON "affiliate_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "affiliate_token_member" ON "affiliate_tokens" USING btree ("affiliate_id");--> statement-breakpoint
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
    or ("admin_audit_events"."action" in ('affiliate.approve','affiliate.payout','affiliate.adjust','affiliate.suspend','affiliate.coupon','affiliate.complimentary','affiliate.terms','affiliate.review','affiliate.code','affiliate.note') and "admin_audit_events"."target_type" = 'affiliate' and "admin_audit_events"."metadata" = '{}'::jsonb)
    or ("admin_audit_events"."action" = 'affiliate.invite' and "admin_audit_events"."target_type" = 'affiliate_invitation' and "admin_audit_events"."result_id" = "admin_audit_events"."target_id" and "admin_audit_events"."metadata" = '{}'::jsonb)
    or ("admin_audit_events"."action" = 'license.resend' and "admin_audit_events"."target_type" = 'license' and "admin_audit_events"."metadata" = '{}'::jsonb)
  ) is true);
--> statement-breakpoint
INSERT INTO affiliate_terms(version,agreement,disclosure,rate_bps,window_days,hold_days,basis)
VALUES ('1','Earn 30% of eligible settled product revenue after discounts, excluding tax. The last eligible referral click lasts 30 days. Refunds and disputes adjust commissions. Earnings mature after 30 days and approved balances are paid manually each month. Self-referrals require review.','Clearly disclose that you may earn a commission from purchases through your referral link.',3000,30,30,'settled_product_net_proportional_refunds');
--> statement-breakpoint
CREATE FUNCTION reject_affiliate_history_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'affiliate_history_is_append_only';
END;
$$;
--> statement-breakpoint
DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['affiliate_terms','affiliate_acceptances','affiliate_reviews','affiliate_sales','affiliate_entries','affiliate_approvals','affiliate_allocations']
  LOOP
    EXECUTE format('CREATE TRIGGER preserve_affiliate_history BEFORE UPDATE OR DELETE OR TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION reject_affiliate_history_change()', tab);
  END LOOP;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION verify_affiliate_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM affiliate_entries credit JOIN affiliate_entries payout ON payout.id=NEW.payout_id
    WHERE credit.id=NEW.entry_id AND credit.kind<>'payout' AND payout.kind='payout'
      AND credit.affiliate_id=payout.affiliate_id AND credit.currency=payout.currency
  ) THEN RAISE EXCEPTION 'affiliate_allocation_mismatch'; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER affiliate_allocation_scope BEFORE INSERT ON affiliate_allocations
FOR EACH ROW EXECUTE FUNCTION verify_affiliate_allocation();
--> statement-breakpoint
CREATE FUNCTION verify_affiliate_payout_total() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE payout uuid;
BEGIN
  IF TG_TABLE_NAME='affiliate_entries' THEN payout=NEW.id; ELSE payout=NEW.payout_id; END IF;
  IF (SELECT amount FROM affiliate_entries WHERE id=payout) <>
    -(SELECT coalesce(sum(e.amount),0) FROM affiliate_allocations a JOIN affiliate_entries e ON e.id=a.entry_id WHERE a.payout_id=payout)
  THEN RAISE EXCEPTION 'affiliate_payout_total_mismatch'; END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER affiliate_payout_total AFTER INSERT ON affiliate_entries
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.kind='payout') EXECUTE FUNCTION verify_affiliate_payout_total();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER affiliate_allocation_total AFTER INSERT ON affiliate_allocations
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verify_affiliate_payout_total();
