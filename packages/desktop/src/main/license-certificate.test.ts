import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { validateStoredCertificate } from './license-certificate';

const keys = vi.hoisted(() => ({ trust: {} as Record<string, string> }));
vi.mock('./license-public-keys', () => ({ LICENSE_PUBLIC_KEYS: keys.trust }));
const pair = generateKeyPairSync('ed25519');
keys.trust['fixture-key'] = pair.publicKey.export({ format: 'pem', type: 'spki' }).toString();
const installationId = '991e3058-70f6-4d37-81af-50ba9bff07cc';
const payload = {
  version: 1,
  licenseId: 'a3758f47-a4a6-43ce-84b4-a11421583f90',
  deviceSubject: '8787a3dfc27016efec737a468c8a1a92491710e26cb22524f08026f5622033c0',
  entitlements: ['desktop_v1'],
  productScope: 'carvd-studio:1.x',
  issuedAt: '2026-01-01T12:00:00.000Z'
};
function certificate(
  body: unknown = payload,
  header: unknown = { alg: 'EdDSA', typ: 'carvd-license', kid: 'fixture-key' }
) {
  const input = [header, body].map((value) => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
  return `${input}.${sign(null, Buffer.from(input), pair.privateKey).toString('base64url')}`;
}

describe('local Carvd Ed25519 certificates', () => {
  it('maps a perpetual certificate to the existing LicenseData interface without an expiry', () => {
    expect(validateStoredCertificate(certificate(), installationId)).toMatchObject({
      email: '',
      customerName: '',
      orderId: 0,
      productName: 'Carvd Studio',
      status: 'active',
      expiresAt: null,
      validatedAt: Date.parse(payload.issuedAt)
    });
  });

  it.each([
    ['991E3058-70F6-4D37-81AF-50BA9BFF07CC', '8787a3dfc27016efec737a468c8a1a92491710e26cb22524f08026f5622033c0'],
    ['271376e6-f9fe-43b5-89fd-29a9579d777c', 'eeae11f2c7ae3bf25b494facfb28e76c5045dbf1807ca90f13d99dc871a8fe22']
  ])('verifies the shared public binding vector for %s', (id, subject) => {
    expect(validateStoredCertificate(certificate({ ...payload, deviceSubject: subject }), id).status).toBe('active');
  });

  it('rejects a valid certificate copied from another installation', () => {
    expect(() => validateStoredCertificate(certificate(), '271376e6-f9fe-43b5-89fd-29a9579d777c')).toThrow(
      'device_mismatch'
    );
  });

  it('rejects a modified body and signature', () => {
    const [header, body, signature] = certificate().split('.');
    const forgedBody = Buffer.from(JSON.stringify({ ...payload, entitlements: ['desktop_v1', 'anything'] })).toString(
      'base64url'
    );
    expect(() => validateStoredCertificate(`${header}.${forgedBody}.${signature}`, installationId)).toThrow(
      'invalid_certificate'
    );
    expect(() => validateStoredCertificate(`${header}.${body}.${'A'.repeat(86)}`, installationId)).toThrow(
      'invalid_certificate'
    );
  });

  it('rejects an unknown signing key', () => {
    expect(() =>
      validateStoredCertificate(
        certificate(payload, { alg: 'EdDSA', typ: 'carvd-license', kid: 'unknown' }),
        installationId
      )
    ).toThrow('unknown_signing_key');
  });

  it.each([
    { alg: 'none', typ: 'carvd-license', kid: 'fixture-key' },
    { alg: 'RS256', typ: 'carvd-license', kid: 'fixture-key' },
    { alg: 'EdDSA', typ: 'JWT', kid: 'fixture-key' },
    { alg: 'EdDSA', typ: 'carvd-license', kid: '__proto__' }
  ])('rejects an untrusted header %j', (header) => {
    expect(() => validateStoredCertificate(certificate(payload, header), installationId)).toThrow();
  });

  it.each([
    { version: 2 },
    { licenseId: '' },
    { deviceSubject: null },
    { productScope: 'other:1.x' },
    { entitlements: [] },
    { entitlements: ['cloud_sync'] },
    { entitlements: [1, 'desktop_v1'] },
    { issuedAt: 'not-a-date' },
    { issuedAt: '2099-01-01T00:00:00.000Z' },
    { expiresAt: '2026-12-01T00:00:00Z' }
  ])('rejects a signed payload outside the perpetual v1 contract %j', (overrides) => {
    expect(() => validateStoredCertificate(certificate({ ...payload, ...overrides }), installationId)).toThrow(
      'invalid_certificate'
    );
  });

  it.each(['', 'x', 'a.b.c', 'null.null.null', 'e30.e30.AA=', 'a.b.c.d'])(
    'rejects malformed compact data safely: %s',
    (value) => {
      expect(() => validateStoredCertificate(value, installationId)).toThrow('invalid_certificate');
    }
  );

  it('rejects malformed installation identities rather than binding them', () => {
    expect(() => validateStoredCertificate(certificate(), '/private/user/path')).toThrow('device_mismatch');
  });
});
