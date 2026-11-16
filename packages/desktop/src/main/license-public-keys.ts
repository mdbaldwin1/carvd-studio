/**
 * Ed25519 SPKI PEM trust set, indexed by the API certificate's kid.
 * Intentionally empty until Task 8 provisions the production public key.
 * Tests inject ephemeral fixture public keys; private keys never belong here.
 */
export const LICENSE_PUBLIC_KEYS: Readonly<Record<string, string>> = Object.freeze({});
