import { createPublicKey } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { LICENSE_PUBLIC_KEYS } from './license-public-keys';

describe('production license trust set', () => {
  it('contains the rotated Ed25519 public key', () => {
    const key = createPublicKey(LICENSE_PUBLIC_KEYS['carvd-prod-2026-12-r2']);

    expect(key.asymmetricKeyType).toBe('ed25519');
  });

  it('retains the previous public key for already-issued perpetual certificates', () => {
    const key = createPublicKey(LICENSE_PUBLIC_KEYS['carvd-prod-2026-12']);

    expect(key.asymmetricKeyType).toBe('ed25519');
  });
});
