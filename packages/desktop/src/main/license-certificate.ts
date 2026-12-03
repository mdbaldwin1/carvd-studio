import { createHash, createPublicKey, verify } from 'node:crypto';
import { LICENSE_PUBLIC_KEYS } from './license-public-keys';
import type { LicenseData } from './license';

function invalid(): never {
  throw new Error('invalid_certificate');
}

/** Verify the compact Ed25519 certificate and its publicly recomputable installation binding. */
export function validateStoredCertificate(certificate: string, installationId: string): LicenseData {
  try {
    if (typeof certificate !== 'string' || certificate.length > 16384) invalid();
    const parts = certificate.split('.');
    if (
      parts.length !== 3 ||
      parts.some(
        (part) => !/^[A-Za-z0-9_-]+$/.test(part) || Buffer.from(part, 'base64url').toString('base64url') !== part
      )
    )
      invalid();
    const [encodedHeader, encodedPayload, signature] = parts;
    const header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'));
    if (
      !header ||
      header.alg !== 'EdDSA' ||
      header.typ !== 'carvd-license' ||
      typeof header.kid !== 'string' ||
      Object.keys(header).sort().join(',') !== 'alg,kid,typ'
    )
      invalid();
    if (!Object.hasOwn(LICENSE_PUBLIC_KEYS, header.kid)) throw new Error('unknown_signing_key');
    const key = createPublicKey(LICENSE_PUBLIC_KEYS[header.kid]);
    if (
      key.asymmetricKeyType !== 'ed25519' ||
      !verify(null, Buffer.from(`${encodedHeader}.${encodedPayload}`), key, Buffer.from(signature, 'base64url'))
    )
      invalid();
    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    if (
      !payload ||
      Object.keys(payload).sort().join(',') !== 'deviceSubject,entitlements,issuedAt,licenseId,productScope,version' ||
      payload.version !== 1 ||
      typeof payload.licenseId !== 'string' ||
      !payload.licenseId ||
      typeof payload.deviceSubject !== 'string' ||
      !/^[0-9a-f]{64}$/.test(payload.deviceSubject) ||
      !Array.isArray(payload.entitlements) ||
      !payload.entitlements.every((value: unknown) => typeof value === 'string') ||
      !payload.entitlements.includes('desktop_v1') ||
      payload.productScope !== 'carvd-studio:1.x' ||
      typeof payload.issuedAt !== 'string' ||
      !Number.isFinite(Date.parse(payload.issuedAt)) ||
      new Date(payload.issuedAt).toISOString() !== payload.issuedAt ||
      Date.parse(payload.issuedAt) > Date.now() + 5 * 60 * 1000
    )
      invalid();
    if (
      typeof installationId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(installationId)
    )
      throw new Error('device_mismatch');
    const subject = createHash('sha256')
      .update(`carvd-installation-v1\0${installationId.toLowerCase()}`, 'utf8')
      .digest('hex');
    if (payload.deviceSubject !== subject) throw new Error('device_mismatch');
    // The privacy-preserving API deliberately supplies no customer or order details.
    return {
      email: '',
      customerName: '',
      orderId: 0,
      productName: 'Carvd Studio',
      variantName: 'Carvd Studio',
      status: 'active',
      activationLimit: 0,
      activationUsage: 1,
      expiresAt: null,
      validatedAt: Date.parse(payload.issuedAt)
    };
  } catch (error) {
    if (
      error instanceof Error &&
      ['invalid_certificate', 'unknown_signing_key', 'device_mismatch'].includes(error.message)
    )
      throw error;
    return invalid();
  }
}
