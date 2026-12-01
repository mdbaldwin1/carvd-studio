CREATE TABLE "auth_restore_quarantines" (
	"user_id" text PRIMARY KEY NOT NULL,
	"quarantined_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "auth_restore_quarantines" ADD CONSTRAINT "auth_restore_quarantines_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- Reconcile unproven legacy suffixes from the restricted manifest after migration.
UPDATE licenses SET key_last_four = '' WHERE key_suffix_safe = false AND key_last_four <> '';
--> statement-breakpoint
UPDATE customers SET display_name = '' WHERE strpos(display_name, '@') > 0;
--> statement-breakpoint
-- Previously issued mail links used a credential-bearing GET. Request a fresh link.
DELETE FROM auth_verifications WHERE starts_with(identifier,'reset-password:') OR starts_with(identifier,'carvd-verify:');
--> statement-breakpoint
DELETE FROM auth_rate_limits WHERE strpos(key,'/reset-password/') > 0 OR strpos(key,'/verify-email') > 0;
--> statement-breakpoint
CREATE FUNCTION reject_quarantined_auth_session() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth_restore_quarantines WHERE user_id=NEW.user_id) THEN
    RAISE EXCEPTION 'restored identity awaits reconciliation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER enforce_restore_quarantine BEFORE INSERT OR UPDATE OF user_id ON auth_sessions
FOR EACH ROW EXECUTE FUNCTION reject_quarantined_auth_session();
