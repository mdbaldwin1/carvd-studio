import { generateKeyPairSync, sign } from 'node:crypto';
import { app } from 'electron';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { activateRemoteLicense, validateRemoteLicense, deactivateRemoteLicense, LicenseApiError } from './license-api';
import {
  verifyLicense,
  provisionDevelopmentLicense,
  activateLicenseKey,
  deactivateLicenseKey,
  getStoredLicenseKey,
  getStoredLicenseData,
  needsRevalidation,
  formatLicenseKeyForDisplay
} from './license';

const state = vi.hoisted(() => ({ persisted: new Map<string, unknown>(), trust: {} as Record<string, string> }));
vi.mock('electron-store', () => ({
  default: class {
    get(key: string) {
      return globalThis.structuredClone(state.persisted.get(key));
    }
    set(key: string | Record<string, unknown>, value?: unknown) {
      for (const [name, item] of typeof key === 'string' ? [[key, value]] : Object.entries(key))
        state.persisted.set(name as string, globalThis.structuredClone(item));
    }
    delete(key: string) {
      state.persisted.delete(key);
    }
  }
}));
vi.mock('./license-public-keys', () => ({ LICENSE_PUBLIC_KEYS: state.trust }));
vi.mock('./license-api', async (actual) => ({
  ...(await actual<typeof import('./license-api')>()),
  activateRemoteLicense: vi.fn(),
  validateRemoteLicense: vi.fn(),
  deactivateRemoteLicense: vi.fn()
}));
const pair = generateKeyPairSync('ed25519');
state.trust.fixture = pair.publicKey.export({ format: 'pem', type: 'spki' }).toString();
const id = '991e3058-70f6-4d37-81af-50ba9bff07cc';
const legacyData = {
  email: 'customer@example.test',
  customerName: 'Customer',
  orderId: 42,
  productName: 'Carvd Studio',
  variantName: 'Carvd Studio',
  status: 'active',
  activationLimit: 2,
  activationUsage: 1,
  expiresAt: null,
  validatedAt: Date.parse('2020-01-01T00:00:00.000Z')
};
function certificate(subject = '8787a3dfc27016efec737a468c8a1a92491710e26cb22524f08026f5622033c0') {
  const input = [
    { alg: 'EdDSA', typ: 'carvd-license', kid: 'fixture' },
    {
      version: 1,
      licenseId: 'license-id',
      deviceSubject: subject,
      entitlements: ['desktop_v1'],
      productScope: 'carvd-studio:1.x',
      issuedAt: '2026-01-01T00:00:00.000Z'
    }
  ]
    .map((value) => Buffer.from(JSON.stringify(value)).toString('base64url'))
    .join('.');
  return `${input}.${sign(null, Buffer.from(input), pair.privateKey).toString('base64url')}`;
}
function seedLegacy() {
  state.persisted.set('license_key', 'PAID-KEY');
  state.persisted.set('license_data', legacyData);
  state.persisted.set('license_instance_id', 'legacy-instance');
  state.persisted.set('license_validated_at', legacyData.validatedAt);
}

describe('certificate-first license lifecycle', () => {
  beforeEach(() => {
    state.persisted.clear();
    vi.clearAllMocks();
    vi.stubEnv('NODE_ENV', 'production');
    Object.defineProperty(app, 'isPackaged', { value: true, configurable: true });
    state.persisted.set('license_installation_id', id);
    vi.mocked(activateRemoteLicense).mockResolvedValue({
      licenseId: 'license-id',
      activationId: 'activation-id',
      certificate: certificate()
    });
    vi.mocked(deactivateRemoteLicense).mockResolvedValue({ deactivated: true });
    vi.mocked(validateRemoteLicense).mockResolvedValue({
      valid: true,
      licenseId: 'license-id',
      activationId: 'activation-id',
      entitlements: ['desktop_v1']
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('provisions local access and clears stale activation material without remote operations', async () => {
    seedLegacy();
    state.persisted.set('license_certificate', 'stale-certificate');
    Object.defineProperty(app, 'isPackaged', { value: false, configurable: true });
    vi.stubEnv('NODE_ENV', 'development');
    expect(getStoredLicenseKey()).toBeNull();
    expect(getStoredLicenseData()).toBeNull();
    expect(await verifyLicense('PAID-KEY', true)).toMatchObject({ valid: false });
    expect(await activateLicenseKey('PAID-KEY')).toMatchObject({ valid: false });
    await provisionDevelopmentLicense();
    expect(getStoredLicenseKey()).toBe('DEV-TEST-LICENSE-KEY');
    expect(getStoredLicenseData()).toMatchObject({ status: 'active', expiresAt: null });
    expect(state.persisted.has('license_certificate')).toBe(false);
    expect(state.persisted.has('license_instance_id')).toBe(false);
    expect(await deactivateLicenseKey()).toEqual({ success: true });
    expect(activateRemoteLicense).not.toHaveBeenCalled();
    expect(validateRemoteLicense).not.toHaveBeenCalled();
    expect(deactivateRemoteLicense).not.toHaveBeenCalled();
  });

  it('clears copied customer activation records locally in unpackaged builds', async () => {
    seedLegacy();
    Object.defineProperty(app, 'isPackaged', { value: false, configurable: true });
    expect(await deactivateLicenseKey()).toEqual({ success: true });
    expect(state.persisted.has('license_key')).toBe(false);
    expect(deactivateRemoteLicense).not.toHaveBeenCalled();
  });

  it('does not provision automatic access in explicit test mode or packaged builds', async () => {
    await provisionDevelopmentLicense();
    expect(getStoredLicenseKey()).toBeNull();
    Object.defineProperty(app, 'isPackaged', { value: false, configurable: true });
    vi.stubEnv('NODE_ENV', 'test');
    await provisionDevelopmentLicense();
    expect(getStoredLicenseKey()).toBeNull();
  });

  it('hides cached development access in packaged builds despite test environment flags', async () => {
    Object.defineProperty(app, 'isPackaged', { value: false, configurable: true });
    await activateLicenseKey('DEV-TEST-LICENSE-KEY');
    Object.defineProperty(app, 'isPackaged', { value: true, configurable: true });
    vi.stubEnv('NODE_ENV', 'test');
    expect(getStoredLicenseKey()).toBeNull();
    expect(getStoredLicenseData()).toBeNull();
    expect(await verifyLicense(' DEV-TEST-LICENSE-KEY ')).toMatchObject({ valid: false });
    expect(await deactivateLicenseKey()).toEqual({ success: true });
    expect(deactivateRemoteLicense).not.toHaveBeenCalled();
  });

  it('migrates the stored key and legacy instance, persists a verified certificate, and removes legacy fallback', async () => {
    seedLegacy();
    const result = await verifyLicense('PAID-KEY');
    expect(result.valid).toBe(true);
    expect(activateRemoteLicense).toHaveBeenCalledWith('PAID-KEY', id, 'legacy-instance');
    expect(state.persisted.get('license_certificate')).toBe(certificate());
    expect(state.persisted.get('license_activation_id')).toBe('activation-id');
    expect(state.persisted.get('license_certificate_issued')).toBe(true);
    expect(state.persisted.has('license_instance_id')).toBe(false);
    expect(state.persisted.has('license_migration_cache')).toBe(false);
    expect(state.persisted.has('license_validated_at')).toBe(false);
  });

  it('launches locally indefinitely with a valid certificate, regardless of cached timestamps', async () => {
    await activateLicenseKey('PAID-KEY');
    vi.clearAllMocks();
    state.persisted.set('license_validated_at', 1);
    expect(await verifyLicense('PAID-KEY')).toMatchObject({ valid: true, data: { expiresAt: null } });
    expect(activateRemoteLicense).not.toHaveBeenCalled();
    expect(validateRemoteLicense).not.toHaveBeenCalled();
    expect(needsRevalidation()).toBe(false);
  });

  it('honors pre-upgrade paid cache older than seven days when migration is unreachable', async () => {
    seedLegacy();
    vi.mocked(activateRemoteLicense).mockRejectedValue(new LicenseApiError('network_error', true));
    expect(await verifyLicense('PAID-KEY')).toMatchObject({ valid: true, migrationPending: true, data: legacyData });
    expect(state.persisted.get('license_migration_pending')).toBe(true);
    expect(getStoredLicenseKey()).toBe('PAID-KEY');
    expect(getStoredLicenseData()).toEqual(legacyData);
    expect(state.persisted.get('license_instance_id')).toBe('legacy-instance');
    expect(await verifyLicense('PAID-KEY')).toMatchObject({ valid: true, migrationPending: true });
  });

  it('preserves paid migration access across a malformed 403 revocation envelope without persisting rejection', async () => {
    seedLegacy();
    const transport = await vi.importActual<typeof import('./license-api')>('./license-api');
    vi.mocked(activateRemoteLicense).mockImplementation(transport.activateRemoteLicense);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ error: { code: 'license_revoked' } }), { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await verifyLicense('PAID-KEY')).toMatchObject({ valid: true, migrationPending: true, data: legacyData });
    expect(state.persisted.has('license_migration_rejected')).toBe(false);
    expect(state.persisted.get('license_migration_cache')).toEqual({ key: 'PAID-KEY', data: legacyData });
    expect(state.persisted.get('license_instance_id')).toBe('legacy-instance');
    fetchMock.mockRejectedValue(new Error('network unavailable'));
    expect(await verifyLicense('PAID-KEY')).toMatchObject({ valid: true, migrationPending: true, data: legacyData });
    expect(getStoredLicenseData()).toEqual(legacyData);
  });

  it('preserves a signed certificate across a malformed 403 revocation during explicit refresh', async () => {
    await activateLicenseKey('PAID-KEY');
    const stored = state.persisted.get('license_certificate');
    const transport = await vi.importActual<typeof import('./license-api')>('./license-api');
    vi.mocked(validateRemoteLicense).mockImplementation(transport.validateRemoteLicense);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 'license_revoked' } }), { status: 403 }))
    );
    expect(await verifyLicense('PAID-KEY', true)).toMatchObject({ valid: true });
    expect(state.persisted.get('license_certificate')).toBe(stored);
    expect(state.persisted.has('license_migration_rejected')).toBe(false);
  });

  it('never grants a new key access or consumes another activation through migration fallback', async () => {
    seedLegacy();
    vi.mocked(activateRemoteLicense).mockRejectedValue(new LicenseApiError('network_error', true));
    expect(await activateLicenseKey('NEW-KEY')).toMatchObject({ valid: false });
    expect(getStoredLicenseKey()).toBe('PAID-KEY');
    expect(state.persisted.has('license_migration_pending')).toBe(false);
  });

  it('verifies a newly entered key without consuming an activation slot', async () => {
    vi.mocked(validateRemoteLicense).mockRejectedValue(new LicenseApiError('activation_not_found'));
    expect(await verifyLicense('NEW-KEY')).toMatchObject({ valid: false, requiresActivation: true });
    expect(validateRemoteLicense).toHaveBeenCalledWith('NEW-KEY', id);
    expect(activateRemoteLicense).not.toHaveBeenCalled();
    expect(getStoredLicenseKey()).toBeNull();
  });

  it('does not grant legacy access from incomplete, inactive or expired cached data', async () => {
    vi.mocked(activateRemoteLicense).mockRejectedValue(new LicenseApiError('network_error', true));
    for (const data of [
      {},
      { ...legacyData, status: 'disabled' },
      { ...legacyData, expiresAt: '2020-01-01T00:00:00Z' }
    ]) {
      state.persisted.clear();
      seedLegacy();
      state.persisted.set('license_data', data);
      expect(await verifyLicense('PAID-KEY')).toMatchObject({ valid: false });
    }
  });

  it('honors an authoritative invalid-key result rather than the legacy cache', async () => {
    seedLegacy();
    vi.mocked(activateRemoteLicense).mockRejectedValue(new LicenseApiError('invalid_license'));
    expect(await verifyLicense('PAID-KEY')).toMatchObject({ valid: false, error: 'License key was not recognized.' });
    // Network failures must not resurrect a cache rejected by an authoritative response.
    vi.mocked(activateRemoteLicense).mockRejectedValue(new LicenseApiError('network_error', true));
    expect(await verifyLicense('PAID-KEY')).toMatchObject({ valid: false });
  });

  it('preserves its certificate across an explicit online refresh outage', async () => {
    await activateLicenseKey('PAID-KEY');
    const stored = state.persisted.get('license_certificate');
    vi.mocked(validateRemoteLicense).mockRejectedValue(new LicenseApiError('network_error', true));
    expect(await verifyLicense('PAID-KEY', true)).toMatchObject({ valid: true });
    expect(state.persisted.get('license_certificate')).toBe(stored);
  });

  it('cannot fall back to unsigned legacy data after a certificate has been issued', async () => {
    seedLegacy();
    await verifyLicense('PAID-KEY');
    state.persisted.set('license_certificate', 'tampered');
    state.persisted.set('license_data', legacyData);
    vi.mocked(activateRemoteLicense).mockRejectedValue(new LicenseApiError('network_error', true));
    expect(await verifyLicense('PAID-KEY')).toMatchObject({ valid: false });
    expect(getStoredLicenseData()).toBeNull();
    expect(state.persisted.get('license_certificate')).toBe('tampered');
  });

  it('rejects a freshly returned wrong-device certificate without replacing a paid cache', async () => {
    seedLegacy();
    vi.mocked(activateRemoteLicense).mockResolvedValue({
      licenseId: 'license-id',
      activationId: 'other',
      certificate: certificate('eeae11f2c7ae3bf25b494facfb28e76c5045dbf1807ca90f13d99dc871a8fe22')
    });
    expect(await verifyLicense('PAID-KEY')).toMatchObject({ valid: false });
    expect(state.persisted.has('license_certificate')).toBe(false);
    expect(state.persisted.get('license_data')).toEqual(legacyData);
  });

  it('keeps a valid existing certificate when activating another key fails', async () => {
    await activateLicenseKey('PAID-KEY');
    const stored = state.persisted.get('license_certificate');
    vi.mocked(activateRemoteLicense).mockRejectedValue(new LicenseApiError('network_error', true));
    expect(await activateLicenseKey('NEW-KEY')).toMatchObject({ valid: false });
    expect(state.persisted.get('license_certificate')).toBe(stored);
    expect(await verifyLicense('PAID-KEY')).toMatchObject({ valid: true });
  });

  it('clears certificate and legacy state only after successful idempotent remote deactivation', async () => {
    await activateLicenseKey('PAID-KEY');
    expect(await deactivateLicenseKey()).toEqual({ success: true });
    expect(deactivateRemoteLicense).toHaveBeenCalledWith('PAID-KEY', id);
    expect(getStoredLicenseKey()).toBeNull();
    expect(getStoredLicenseData()).toBeNull();
    expect(state.persisted.has('license_certificate')).toBe(false);
    expect(state.persisted.get('license_installation_id')).toBe(id);
    expect(await deactivateLicenseKey()).toEqual({ success: true });
  });

  it('retains paid access and retry identity if deactivation cannot reach the API', async () => {
    await activateLicenseKey('PAID-KEY');
    vi.mocked(deactivateRemoteLicense).mockRejectedValue(new LicenseApiError('network_error', true));
    expect(await deactivateLicenseKey()).toMatchObject({ success: false });
    expect(await verifyLicense('PAID-KEY')).toMatchObject({ valid: true });
    expect(getStoredLicenseKey()).toBe('PAID-KEY');
  });

  it('claims an unmigrated legacy slot before deactivating and clearing its retry identity', async () => {
    seedLegacy();
    vi.mocked(activateRemoteLicense).mockRejectedValueOnce(new LicenseApiError('network_error', true));
    expect(await verifyLicense('PAID-KEY')).toMatchObject({ valid: true, migrationPending: true });

    vi.mocked(activateRemoteLicense).mockResolvedValue({
      licenseId: 'license-id',
      activationId: 'activation-id',
      certificate: certificate()
    });
    expect(await deactivateLicenseKey()).toEqual({ success: true });
    expect(activateRemoteLicense).toHaveBeenCalledTimes(1);
    expect(deactivateRemoteLicense).toHaveBeenCalledWith('PAID-KEY', id, 'legacy-instance');
    expect(getStoredLicenseKey()).toBeNull();
    expect(state.persisted.has('license_instance_id')).toBe(false);
  });

  it('retries legacy deactivation with the same retained identity after a lost response', async () => {
    seedLegacy();
    vi.mocked(deactivateRemoteLicense)
      .mockRejectedValueOnce(new LicenseApiError('network_error', true))
      .mockResolvedValueOnce({ deactivated: true });

    expect(await deactivateLicenseKey()).toMatchObject({ success: false });
    expect(state.persisted.get('license_instance_id')).toBe('legacy-instance');
    expect(getStoredLicenseKey()).toBe('PAID-KEY');
    expect(await deactivateLicenseKey()).toEqual({ success: true });
    expect(deactivateRemoteLicense).toHaveBeenNthCalledWith(1, 'PAID-KEY', id, 'legacy-instance');
    expect(deactivateRemoteLicense).toHaveBeenNthCalledWith(2, 'PAID-KEY', id, 'legacy-instance');
    expect(getStoredLicenseKey()).toBeNull();
  });

  it('waits for in-flight activation before freeing its slot and clearing local state', async () => {
    let complete!: (value: { licenseId: string; activationId: string; certificate: string }) => void;
    vi.mocked(activateRemoteLicense).mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      })
    );
    const activation = activateLicenseKey('NEW-KEY');
    const deactivation = deactivateLicenseKey();
    expect(deactivateRemoteLicense).not.toHaveBeenCalled();
    complete({ licenseId: 'license-id', activationId: 'activation-id', certificate: certificate() });
    await activation;
    expect(await deactivation).toEqual({ success: true });
    expect(deactivateRemoteLicense).toHaveBeenCalledWith('NEW-KEY', id);
    expect(getStoredLicenseKey()).toBeNull();
  });

  it('allows the test key only in unpackaged builds and deactivates it locally', async () => {
    Object.defineProperty(app, 'isPackaged', { value: false, configurable: true });
    vi.stubEnv('NODE_ENV', 'development');
    expect(await activateLicenseKey('DEV-TEST-LICENSE-KEY')).toMatchObject({
      valid: true,
      data: { email: 'developer@test.local' }
    });
    expect(await deactivateLicenseKey()).toEqual({ success: true });
    expect(activateRemoteLicense).not.toHaveBeenCalled();
    expect(deactivateRemoteLicense).not.toHaveBeenCalled();
    Object.defineProperty(app, 'isPackaged', { value: true, configurable: true });
    vi.stubEnv('NODE_ENV', 'production');
    vi.mocked(activateRemoteLicense).mockRejectedValue(new LicenseApiError('invalid_license'));
    expect(await verifyLicense('DEV-TEST-LICENSE-KEY')).toMatchObject({ valid: false });
  });

  it('never accepts the development test key from a packaged build', async () => {
    Object.defineProperty(app, 'isPackaged', { value: true, configurable: true });
    vi.stubEnv('NODE_ENV', 'development');
    expect(await activateLicenseKey('DEV-TEST-LICENSE-KEY')).toMatchObject({
      valid: false,
      error: 'License key was not recognized.'
    });
    expect(await verifyLicense('DEV-TEST-LICENSE-KEY', true)).toMatchObject({
      valid: false,
      error: 'License key was not recognized.'
    });
    expect(activateRemoteLicense).not.toHaveBeenCalled();
    expect(validateRemoteLicense).not.toHaveBeenCalled();
  });

  it('never treats a development test-key cache as a paid migration cache in production', async () => {
    seedLegacy();
    state.persisted.set('license_key', 'DEV-TEST-LICENSE-KEY');
    vi.mocked(activateRemoteLicense).mockRejectedValue(new LicenseApiError('network_error', true));
    expect(await verifyLicense('DEV-TEST-LICENSE-KEY')).toMatchObject({ valid: false });
  });

  it('requires migration when no locally verifiable certificate exists', () => {
    expect(needsRevalidation()).toBe(true);
  });
  it('masks long license keys for display', () => {
    expect(formatLicenseKeyForDisplay('SHORT')).toBe('SHORT');
    expect(formatLicenseKeyForDisplay('ABCD1234-EFGH5678-IJKL9012-MNOP3456')).toBe('ABCD1234...MNOP3456');
  });
});
