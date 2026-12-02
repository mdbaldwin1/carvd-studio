/**
 * Ed25519 SPKI PEM trust set, indexed by the API certificate's kid.
 * Tests inject ephemeral fixture public keys; private keys never belong here.
 */
export const LICENSE_PUBLIC_KEYS: Readonly<Record<string, string>> = Object.freeze({
  'carvd-prod-2026-12': `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA4n+Adg2vQzaPkLMU5476qqBRIRIejstIwpe1NKuQx1Y=
-----END PUBLIC KEY-----`,
  'carvd-prod-2026-12-r2': `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAW7+VvKwISe6DU65Qn1R+lnv1i9+I2VFkFv/D2tdYhsM=
-----END PUBLIC KEY-----`
});
