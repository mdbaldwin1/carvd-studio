-- Run on the isolated restored database before enabling any browser ingress.
-- Restored credentials and roles stay quarantined until reconciled per identity.
BEGIN;
LOCK TABLE auth_users, auth_sessions, auth_verifications, auth_restore_quarantines IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO auth_restore_quarantines(user_id) SELECT id FROM auth_users ON CONFLICT DO NOTHING;
DELETE FROM auth_sessions;
-- Includes unexpired reset, TOTP challenge, email confirmation and trusted-device records.
DELETE FROM auth_verifications;
COMMIT;
