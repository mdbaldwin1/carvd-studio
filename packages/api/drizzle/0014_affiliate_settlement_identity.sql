CREATE TABLE "affiliate_identity_history" (
	"sequence" bigserial PRIMARY KEY NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"sealed_digest" text NOT NULL,
	"customer_id" uuid,
	"effective_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "affiliate_settlement_jobs" ADD COLUMN "buyer_tag" text;--> statement-breakpoint
ALTER TABLE "affiliate_settlement_jobs" ADD COLUMN "buyer_customer_id" uuid;--> statement-breakpoint
ALTER TABLE "affiliate_identity_history" ADD CONSTRAINT "affiliate_identity_history_affiliate_id_affiliate_members_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "affiliate_identity_at" ON "affiliate_identity_history" USING btree ("affiliate_id","effective_at","sequence");
--> statement-breakpoint
-- Separate identity comparisons from the application-wide lookup pepper. The key is
-- generated per database and remains behind a function with a fixed search path.
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;
--> statement-breakpoint
CREATE SCHEMA affiliate_private;
--> statement-breakpoint
REVOKE ALL ON SCHEMA affiliate_private FROM PUBLIC;
--> statement-breakpoint
CREATE TABLE affiliate_private.identity_key (
  singleton boolean PRIMARY KEY CHECK(singleton),
  secret bytea NOT NULL CHECK(octet_length(secret)=32)
);
--> statement-breakpoint
INSERT INTO affiliate_private.identity_key VALUES(true,public.gen_random_bytes(32));
--> statement-breakpoint
CREATE TRIGGER preserve_affiliate_identity_key BEFORE UPDATE OR DELETE OR TRUNCATE ON affiliate_private.identity_key FOR EACH STATEMENT EXECUTE FUNCTION reject_affiliate_history_change();
--> statement-breakpoint
CREATE FUNCTION public.affiliate_seal_identity_digest(address text) RETURNS text
LANGUAGE sql VOLATILE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT encode(public.pgp_sym_encrypt(encode(sha256(convert_to(lower(btrim(address)),'UTF8')),'hex'),encode(secret,'hex'),'cipher-algo=aes256,compress-algo=0'),'hex')
  FROM affiliate_private.identity_key WHERE singleton
$$;
--> statement-breakpoint
CREATE FUNCTION public.affiliate_open_identity_digest(sealed text) RETURNS text
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.pgp_sym_decrypt(decode(sealed,'hex'),encode(secret,'hex'))
  FROM affiliate_private.identity_key WHERE singleton
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.affiliate_seal_identity_digest(text), public.affiliate_open_identity_digest(text) FROM PUBLIC;
--> statement-breakpoint
-- Start a known interval for existing members, without inferring identity before this migration.
INSERT INTO affiliate_identity_history(affiliate_id,sealed_digest,customer_id)
SELECT m.id,public.affiliate_seal_identity_digest(u.email),c.customer_id FROM affiliate_members m
JOIN auth_users u ON u.id=m.user_id LEFT JOIN customer_accounts c ON c.user_id=m.user_id;
--> statement-breakpoint
CREATE FUNCTION snapshot_affiliate_identity(owner_id text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE member uuid; address text; linked uuid; previous affiliate_identity_history%ROWTYPE;
BEGIN
  SELECT id INTO member FROM affiliate_members WHERE user_id=owner_id FOR UPDATE;
  IF member IS NULL THEN RETURN; END IF;
  SELECT u.email,c.customer_id INTO address,linked FROM auth_users u
    LEFT JOIN customer_accounts c ON c.user_id=u.id WHERE u.id=owner_id;
  SELECT * INTO previous FROM affiliate_identity_history WHERE affiliate_id=member ORDER BY effective_at DESC,sequence DESC LIMIT 1;
  IF (public.affiliate_open_identity_digest(previous.sealed_digest),previous.customer_id) IS DISTINCT FROM (encode(sha256(convert_to(lower(btrim(address)),'UTF8')),'hex'),linked) THEN
    INSERT INTO affiliate_identity_history(affiliate_id,sealed_digest,customer_id) VALUES(member,public.affiliate_seal_identity_digest(address),linked);
  END IF;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION record_affiliate_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='auth_users' THEN PERFORM snapshot_affiliate_identity(NEW.id);
  ELSIF TG_OP='DELETE' THEN PERFORM snapshot_affiliate_identity(OLD.user_id);
  ELSE
    IF TG_OP='UPDATE' AND OLD.user_id IS DISTINCT FROM NEW.user_id THEN PERFORM snapshot_affiliate_identity(OLD.user_id); END IF;
    PERFORM snapshot_affiliate_identity(NEW.user_id);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER affiliate_identity_enrolled AFTER INSERT ON affiliate_members FOR EACH ROW EXECUTE FUNCTION record_affiliate_identity();
--> statement-breakpoint
CREATE TRIGGER affiliate_identity_address AFTER UPDATE OF email ON auth_users FOR EACH ROW WHEN (OLD.email IS DISTINCT FROM NEW.email) EXECUTE FUNCTION record_affiliate_identity();
--> statement-breakpoint
CREATE TRIGGER affiliate_identity_link AFTER INSERT OR UPDATE OR DELETE ON customer_accounts FOR EACH ROW EXECUTE FUNCTION record_affiliate_identity();
--> statement-breakpoint
CREATE TRIGGER preserve_affiliate_history BEFORE UPDATE OR DELETE OR TRUNCATE ON affiliate_identity_history FOR EACH STATEMENT EXECUTE FUNCTION reject_affiliate_history_change();
--> statement-breakpoint
CREATE TRIGGER preserve_affiliate_observation BEFORE UPDATE OF receipt_id,intent_id,sale,coupons,refunded,disputed,source,buyer_tag,buyer_customer_id ON affiliate_settlement_jobs FOR EACH ROW EXECUTE FUNCTION reject_affiliate_history_change();
