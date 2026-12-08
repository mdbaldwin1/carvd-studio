/**
 * Ed25519 SPKI PEM trust set, indexed by the API certificate's kid.
 * Tests inject ephemeral fixture public keys; private keys never belong here.
 */
export const LICENSE_PUBLIC_KEYS: Readonly<Record<string, string>> = Object.freeze({
  'carvd-prod-2026-12-r3': `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAKCSj5Sl3DbxdS37O2N3lfxVyXcXQKgCkAwZpE/XUGCg=
-----END PUBLIC KEY-----`
});
