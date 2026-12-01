const { createPublicKey } = require('node:crypto');

// Build-time only. Ordinary builds never read fixture trust material.
function licenseE2EBuild(env) {
  if (env.CARVD_LICENSE_E2E_BUILD !== '1') return undefined;
  const publicKey = env.CARVD_E2E_LICENSE_PUBLIC_KEY;
  const url = new URL(env.CARVD_E2E_LICENSE_URL);
  if (
    url.protocol !== 'https:' ||
    url.hostname !== '127.0.0.1' ||
    url.pathname !== '/v1' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    throw new Error('E2E licensing requires loopback HTTPS');
  if (
    typeof publicKey !== 'string' ||
    !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\r?\n?$/.test(publicKey) ||
    createPublicKey(publicKey).asymmetricKeyType !== 'ed25519'
  )
    throw new Error('E2E licensing requires an Ed25519 public key');
  return { publicKey, url: url.href, kid: 'carvd-e2e-ephemeral' };
}
module.exports = { licenseE2EBuild };
