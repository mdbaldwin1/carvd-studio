-- Retire older email confirmation records containing an unencrypted provider assertion.
DELETE FROM auth_verifications WHERE starts_with(identifier, 'carvd-verify:');
--> statement-breakpoint
-- Browser auth stays closed until every held identity is reconciled. Each release
-- commits the purge together with the operator's credential/role updates.
CREATE FUNCTION purge_restored_auth_on_release() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM released_identities) THEN RETURN NULL; END IF;
  END IF;
  DELETE FROM auth_sessions;
  DELETE FROM auth_verifications;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER purge_released_auth AFTER DELETE ON auth_restore_quarantines
REFERENCING OLD TABLE AS released_identities FOR EACH STATEMENT
EXECUTE FUNCTION purge_restored_auth_on_release();
--> statement-breakpoint
CREATE TRIGGER purge_truncated_auth AFTER TRUNCATE ON auth_restore_quarantines
FOR EACH STATEMENT EXECUTE FUNCTION purge_restored_auth_on_release();
