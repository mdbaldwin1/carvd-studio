CREATE TABLE "affiliate_eligibility" (
	"sequence" bigserial PRIMARY KEY NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"active" boolean NOT NULL,
	"effective_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "affiliate_payout_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"currency" text NOT NULL,
	"amount" bigint NOT NULL,
	"state" text DEFAULT 'preparing' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"payout_id" uuid,
	CONSTRAINT "affiliate_payout_batches_payout_id_unique" UNIQUE("payout_id"),
	CONSTRAINT "affiliate_batch_state" CHECK ("affiliate_payout_batches"."amount">0 and "affiliate_payout_batches"."state" in ('preparing','reserved','recorded','abandoned') and ("affiliate_payout_batches"."state"='recorded')=("affiliate_payout_batches"."payout_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "affiliate_payout_selection" (
	"batch_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	CONSTRAINT "affiliate_payout_selection_batch_id_entry_id_pk" PRIMARY KEY("batch_id","entry_id")
);
--> statement-breakpoint
CREATE TABLE "affiliate_settlement_jobs" (
	"sequence" bigserial PRIMARY KEY NOT NULL,
	"receipt_id" uuid NOT NULL,
	"intent_id" uuid NOT NULL,
	"sale" boolean NOT NULL,
	"coupons" jsonb NOT NULL,
	"refunded" integer NOT NULL,
	"disputed" boolean NOT NULL,
	"source" jsonb NOT NULL,
	"processed_at" timestamp with time zone,
	"last_attempt_at" timestamp with time zone,
	CONSTRAINT "affiliate_settlement_jobs_receipt_id_unique" UNIQUE("receipt_id")
);
--> statement-breakpoint
ALTER TABLE "admin_audit_events" DROP CONSTRAINT "admin_audit_metadata";--> statement-breakpoint
ALTER TABLE "affiliate_entries" ADD COLUMN "source" jsonb;--> statement-breakpoint
ALTER TABLE "affiliate_sales" ADD COLUMN "evidence_details" jsonb;--> statement-breakpoint
ALTER TABLE "affiliate_eligibility" ADD CONSTRAINT "affiliate_eligibility_affiliate_id_affiliate_members_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_payout_batches" ADD CONSTRAINT "affiliate_payout_batches_affiliate_id_affiliate_members_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_payout_batches" ADD CONSTRAINT "affiliate_payout_batches_payout_id_affiliate_entries_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."affiliate_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_payout_selection" ADD CONSTRAINT "affiliate_selection_batch_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."affiliate_payout_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_payout_selection" ADD CONSTRAINT "affiliate_selection_approved_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."affiliate_approvals"("entry_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_settlement_jobs" ADD CONSTRAINT "affiliate_settlement_jobs_receipt_id_provider_events_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."provider_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_settlement_jobs" ADD CONSTRAINT "affiliate_job_intent_fk" FOREIGN KEY ("intent_id") REFERENCES "public"."stripe_purchase_intents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "affiliate_eligibility_at" ON "affiliate_eligibility" USING btree ("affiliate_id","effective_at","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "one_reserved_currency" ON "affiliate_payout_batches" USING btree ("affiliate_id","currency") WHERE "affiliate_payout_batches"."state" in ('preparing','reserved');--> statement-breakpoint
CREATE INDEX "affiliate_settlement_pending" ON "affiliate_settlement_jobs" USING btree ("intent_id","sequence") WHERE "affiliate_settlement_jobs"."processed_at" is null;--> statement-breakpoint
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
    or ("admin_audit_events"."action" in ('affiliate.approve','affiliate.payout','affiliate.adjust','affiliate.suspend','affiliate.coupon','affiliate.complimentary','affiliate.terms','affiliate.review','affiliate.code','affiliate.note','affiliate.reserve','affiliate.abandon') and "admin_audit_events"."target_type" = 'affiliate' and "admin_audit_events"."metadata" = '{}'::jsonb)
    or ("admin_audit_events"."action" = 'affiliate.invite' and "admin_audit_events"."target_type" = 'affiliate_invitation' and "admin_audit_events"."result_id" = "admin_audit_events"."target_id" and "admin_audit_events"."metadata" = '{}'::jsonb)
    or ("admin_audit_events"."action" = 'license.resend' and "admin_audit_events"."target_type" = 'license' and "admin_audit_events"."metadata" = '{}'::jsonb)
  ) is true);
--> statement-breakpoint
-- Existing settlements keep their snapshots. Historical identity changes cannot be reconstructed from the current profile.
INSERT INTO affiliate_eligibility(affiliate_id,active)
SELECT m.id,coalesce(p.role='affiliate' AND NOT p.suspended AND u.email_verified,false)
FROM affiliate_members m JOIN auth_users u ON u.id=m.user_id LEFT JOIN app_profiles p ON p.user_id=m.user_id;
--> statement-breakpoint
CREATE FUNCTION record_affiliate_eligibility() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner text; member uuid; eligible boolean; previous boolean;
BEGIN
  IF TG_TABLE_NAME='auth_users' THEN owner=NEW.id;
  ELSIF TG_OP='DELETE' THEN owner=OLD.user_id;
  ELSE owner=NEW.user_id; END IF;
  SELECT id INTO member FROM affiliate_members WHERE user_id=owner FOR UPDATE;
  IF member IS NULL THEN RETURN NULL; END IF;
  SELECT coalesce(p.role='affiliate' AND NOT p.suspended AND u.email_verified,false) INTO eligible
    FROM auth_users u LEFT JOIN app_profiles p ON p.user_id=u.id WHERE u.id=owner;
  SELECT active INTO previous FROM affiliate_eligibility WHERE affiliate_id=member ORDER BY effective_at DESC,sequence DESC LIMIT 1;
  IF previous IS DISTINCT FROM eligible THEN
    INSERT INTO affiliate_eligibility(affiliate_id,active) VALUES(member,eligible);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER affiliate_enrolled AFTER INSERT ON affiliate_members FOR EACH ROW EXECUTE FUNCTION record_affiliate_eligibility();
--> statement-breakpoint
CREATE TRIGGER affiliate_profile_changed AFTER INSERT OR UPDATE OF role,suspended OR DELETE ON app_profiles FOR EACH ROW EXECUTE FUNCTION record_affiliate_eligibility();
--> statement-breakpoint
CREATE TRIGGER affiliate_verification_changed AFTER UPDATE OF email_verified ON auth_users FOR EACH ROW EXECUTE FUNCTION record_affiliate_eligibility();
--> statement-breakpoint
CREATE TRIGGER preserve_affiliate_history BEFORE UPDATE OR DELETE OR TRUNCATE ON affiliate_eligibility FOR EACH STATEMENT EXECUTE FUNCTION reject_affiliate_history_change();
--> statement-breakpoint
CREATE TRIGGER preserve_affiliate_history BEFORE UPDATE OR DELETE OR TRUNCATE ON affiliate_payout_selection FOR EACH STATEMENT EXECUTE FUNCTION reject_affiliate_history_change();
--> statement-breakpoint
CREATE FUNCTION verify_affiliate_batch_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT ((OLD.state='preparing' AND NEW.state='reserved') OR (OLD.state='reserved' AND NEW.state IN ('recorded','abandoned'))) OR (OLD.id,OLD.affiliate_id,OLD.currency,OLD.amount,OLD.created_at) IS DISTINCT FROM (NEW.id,NEW.affiliate_id,NEW.currency,NEW.amount,NEW.created_at) THEN
   RAISE EXCEPTION 'affiliate_payout_batch_transition'; END IF;
 IF NEW.state='recorded' AND NOT EXISTS(SELECT 1 FROM affiliate_entries WHERE id=NEW.payout_id AND kind='payout' AND affiliate_id=NEW.affiliate_id AND currency=NEW.currency AND amount=-NEW.amount)
 THEN RAISE EXCEPTION 'affiliate_payout_batch_mismatch'; END IF;
 IF NEW.state='recorded' AND (EXISTS(SELECT entry_id FROM affiliate_payout_selection WHERE batch_id=NEW.id EXCEPT SELECT entry_id FROM affiliate_allocations WHERE payout_id=NEW.payout_id)
 OR EXISTS(SELECT entry_id FROM affiliate_allocations WHERE payout_id=NEW.payout_id EXCEPT SELECT entry_id FROM affiliate_payout_selection WHERE batch_id=NEW.id))
 THEN RAISE EXCEPTION 'affiliate_payout_selection_mismatch'; END IF;
 RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER affiliate_batch_transition BEFORE UPDATE ON affiliate_payout_batches FOR EACH ROW EXECUTE FUNCTION verify_affiliate_batch_transition();

--> statement-breakpoint
-- A reservation's selections can be inserted only by the creating transaction.
CREATE FUNCTION verify_affiliate_reservation_selection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM affiliate_payout_batches b JOIN affiliate_entries e ON e.id=NEW.entry_id
   WHERE b.id=NEW.batch_id AND b.state='preparing'
     AND b.affiliate_id=e.affiliate_id AND b.currency=e.currency AND e.kind<>'payout'
     AND NOT EXISTS(SELECT 1 FROM affiliate_allocations a WHERE a.entry_id=e.id))
 THEN RAISE EXCEPTION 'affiliate_selection_is_sealed'; END IF;
 RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER affiliate_reservation_selection BEFORE INSERT ON affiliate_payout_selection FOR EACH ROW EXECUTE FUNCTION verify_affiliate_reservation_selection();
--> statement-breakpoint
CREATE FUNCTION verify_affiliate_reservation_total() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM affiliate_payout_batches WHERE id=NEW.id AND state='preparing') OR NEW.amount<>(SELECT coalesce(sum(e.amount),0) FROM affiliate_payout_selection s JOIN affiliate_entries e ON e.id=s.entry_id WHERE s.batch_id=NEW.id)
 THEN RAISE EXCEPTION 'affiliate_reservation_total_mismatch'; END IF;
 RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER affiliate_reservation_total AFTER INSERT ON affiliate_payout_batches DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verify_affiliate_reservation_total();

--> statement-breakpoint
CREATE TRIGGER preserve_affiliate_history BEFORE DELETE OR TRUNCATE ON affiliate_payout_batches FOR EACH STATEMENT EXECUTE FUNCTION reject_affiliate_history_change();
--> statement-breakpoint
-- Previously issued entries lack provider evidence. Require a source on each new entry.
CREATE FUNCTION verify_affiliate_entry_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (jsonb_typeof(NEW.source)='object' AND NEW.source->>'category' IN ('sale','refund','dispute','manual_adjustment','payout','review') AND length(NEW.source->>'resource')>0) IS NOT TRUE
 THEN RAISE EXCEPTION 'affiliate_entry_source_required'; END IF;
 RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER affiliate_entry_source BEFORE INSERT ON affiliate_entries FOR EACH ROW EXECUTE FUNCTION verify_affiliate_entry_source();
