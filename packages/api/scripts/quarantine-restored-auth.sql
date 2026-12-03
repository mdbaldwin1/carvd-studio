-- Run on the isolated restored database before enabling any browser ingress.
-- Apply migration 0017 first. As long as any quarantine remains, every browser
-- auth and protected identity request stays closed. Release reconciled rows only
-- in the same audited transaction as the identity changes.
BEGIN;
LOCK TABLE auth_users, auth_sessions, auth_verifications, auth_restore_quarantines IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO auth_restore_quarantines(user_id) SELECT id FROM auth_users ON CONFLICT DO NOTHING;
DELETE FROM auth_sessions;
-- Includes unexpired reset, TOTP challenge, email confirmation and trusted-device records.
DELETE FROM auth_verifications;
COMMIT;
