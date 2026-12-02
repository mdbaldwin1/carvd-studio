import { createPublicKey } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { LICENSE_PUBLIC_KEYS } from './license-public-keys';

describe('production license trust set', () => {
  it('contains only the uncompromised rotated Ed25519 public key', () => {
    expect(Object.keys(LICENSE_PUBLIC_KEYS)).toEqual(['carvd-prod-2026-12-r3']);

    const key = createPublicKey(LICENSE_PUBLIC_KEYS['carvd-prod-2026-12-r3']);

    expect(key.asymmetricKeyType).toBe('ed25519');
  });
});
