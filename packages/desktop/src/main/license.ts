/** Perpetual local certificates, with a one-way compatibility path for pre-upgrade paid caches. */
import './userData';
import Store from 'electron-store';
import { DEV_LICENSE_KEY, isLocalLicenseRuntime, isLocalRuntime, isTestRuntime } from './runtimeMode';
import { activateRemoteLicense, validateRemoteLicense, deactivateRemoteLicense, LicenseApiError } from './license-api';
import { validateStoredCertificate } from './license-certificate';
import { getInstallationId } from './installation-id';

const store = new Store();
let mutations: Promise<unknown> = Promise.resolve();
const pending = new Map<string, Promise<LicenseVerificationResult>>();

// Remote activation/deactivation and their local commits must complete in intent order.
function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = mutations.then(operation, operation);
  mutations = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

export interface LicenseData {
  email: string;
  customerName: string;
  orderId: number;
  productName: string;
  variantName: string;
  status: string;
  activationLimit: number;
  activationUsage: number;
  expiresAt: string | null;
  validatedAt: number;
}

export interface LicenseVerificationResult {
  valid: boolean;
  data?: LicenseData;
  error?: string;
  requiresActivation?: boolean;
  migrationPending?: boolean;
}

function isDevTestKey(key: string): boolean {
  return isLocalLicenseRuntime() && key === DEV_LICENSE_KEY;
}

function rejectsLicenseKey(key: string): boolean {
  return isLocalLicenseRuntime() ? key !== DEV_LICENSE_KEY : key === DEV_LICENSE_KEY;
}

export async function provisionDevelopmentLicense(): Promise<void> {
  if (isLocalRuntime() && !isTestRuntime()) await verifyLicense(DEV_LICENSE_KEY);
}

function rejectedReservedKey(): LicenseVerificationResult {
  return { valid: false, error: 'License key was not recognized.' };
}

function devData(): LicenseData {
  return {
    email: 'developer@test.local',
    customerName: 'Development User',
    orderId: 0,
    productName: 'Carvd Studio',
    variantName: 'Carvd Studio',
    status: 'active',
    activationLimit: 999,
    activationUsage: 1,
    expiresAt: null,
    validatedAt: Date.now()
  };
}

function paidLegacy(value: unknown): value is LicenseData {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<LicenseData>;
  return (
    data.status === 'active' &&
    typeof data.email === 'string' &&
    typeof data.customerName === 'string' &&
    typeof data.orderId === 'number' &&
    Number.isFinite(data.orderId) &&
    typeof data.productName === 'string' &&
    typeof data.variantName === 'string' &&
    typeof data.activationLimit === 'number' &&
    data.activationLimit > 0 &&
    typeof data.activationUsage === 'number' &&
    data.activationUsage > 0 &&
    typeof data.validatedAt === 'number' &&
    Number.isFinite(data.validatedAt) &&
    (data.expiresAt === null || (typeof data.expiresAt === 'string' && Date.parse(data.expiresAt) > Date.now()))
  );
}

function localCertificate(key: string): LicenseData | null {
  if (store.get('license_key') !== key) return null;
  const certificate = store.get('license_certificate');
  if (typeof certificate !== 'string') return null;
  try {
    return validateStoredCertificate(certificate, getInstallationId());
  } catch {
    return null;
  }
}

function legacyCache(key: string): LicenseData | null {
  if (
    key === DEV_LICENSE_KEY ||
    store.get('license_certificate') !== undefined ||
    store.get('license_certificate_issued') ||
    store.get('license_migration_rejected') ||
    store.get('license_key') !== key
  )
    return null;
  const snapshot = store.get('license_migration_cache') as { key?: string; data?: unknown } | undefined;
  if (snapshot) return snapshot.key === key && paidLegacy(snapshot.data) ? snapshot.data : null;
  const data = store.get('license_data');
  if (!paidLegacy(data)) return null;
  // New code never writes unsigned paid data. Only an already-present legacy cache can enter this path.
  store.set('license_migration_cache', { key, data });
  return data;
}

function failure(error: unknown): LicenseVerificationResult {
  return {
    valid: false,
    error:
      error instanceof LicenseApiError
        ? error.message
        : 'The license certificate could not be verified. Please try again or contact support.'
  };
}

async function migrateOrActivate(key: string): Promise<LicenseVerificationResult> {
  const legacy = legacyCache(key);
  const instance = store.get('license_key') === key ? store.get('license_instance_id') : undefined;
  try {
    const result = await activateRemoteLicense(
      key,
      getInstallationId(),
      typeof instance === 'string' ? instance : undefined
    );
    const data = validateStoredCertificate(result.certificate, getInstallationId());
    // electron-store's object setter commits these related fields in one write.
    store.set({
      license_key: key,
      license_data: data,
      license_certificate: result.certificate,
      license_activation_id: result.activationId,
      license_certificate_issued: true
    });
    for (const name of [
      'license_validated_at',
      'license_instance_id',
      'license_migration_cache',
      'license_migration_pending',
      'license_migration_rejected'
    ])
      store.delete(name);
    return { valid: true, data };
  } catch (error) {
    if (error instanceof LicenseApiError && error.unavailable && legacy) {
      store.set('license_migration_pending', true);
      return { valid: true, data: legacy, migrationPending: true };
    }
    if (
      error instanceof LicenseApiError &&
      ['invalid_license', 'license_disabled', 'license_revoked', 'entitlement_inactive'].includes(error.code) &&
      store.get('license_key') === key
    ) {
      store.set('license_migration_rejected', true);
      store.delete('license_migration_cache');
      store.delete('license_migration_pending');
    }
    return failure(error);
  }
}

/** Normal launches verify locally; skipCache is reserved for an explicitly requested online refresh. */
export function verifyLicense(licenseKey: string, skipCache = false): Promise<LicenseVerificationResult> {
  const key = licenseKey.replace(/^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g, '');
  if (rejectsLicenseKey(key)) return Promise.resolve(rejectedReservedKey());
  const operationKey = `${skipCache ? 'refresh' : 'verify'}:${key}`;
  const existing = pending.get(operationKey);
  if (existing) return existing;
  const result = verify(key, skipCache);
  pending.set(operationKey, result);
  const clearPending = () => {
    if (pending.get(operationKey) === result) pending.delete(operationKey);
  };
  void result.then(clearPending, clearPending);
  return result;
}

async function verify(key: string, refresh: boolean): Promise<LicenseVerificationResult> {
  if (isDevTestKey(key)) {
    const data = devData();
    for (const name of [
      'license_instance_id',
      'license_certificate',
      'license_activation_id',
      'license_certificate_issued',
      'license_migration_cache',
      'license_migration_pending',
      'license_migration_rejected'
    ])
      store.delete(name);
    store.set({ license_key: key, license_data: data });
    return { valid: true, data };
  }
  if (store.get('license_key') !== key) {
    try {
      await validateRemoteLicense(key, getInstallationId());
    } catch (error) {
      if (!(error instanceof LicenseApiError) || error.code !== 'activation_not_found') return failure(error);
    }
    // Verification alone must never consume a slot for a newly entered key.
    return { valid: false, requiresActivation: true, error: 'Activate this license for this installation.' };
  }
  const data = localCertificate(key);
  if (data) {
    if (!refresh) return { valid: true, data };
    try {
      await validateRemoteLicense(key, getInstallationId());
      return { valid: true, data };
    } catch (error) {
      return error instanceof LicenseApiError && error.unavailable ? { valid: true, data } : failure(error);
    }
  }
  return serialize(() => migrateOrActivate(key));
}

export function activateLicenseKey(licenseKey: string): Promise<LicenseVerificationResult> {
  const key = licenseKey.replace(/^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g, '');
  if (rejectsLicenseKey(key)) return Promise.resolve(rejectedReservedKey());
  return serialize(() => (isDevTestKey(key) ? verify(key, false) : migrateOrActivate(key)));
}

/** A failed request retains the certificate and identity so the user can retry freeing the slot. */
export function deactivateLicenseKey(): Promise<{ success: boolean; error?: string }> {
  return serialize(deactivate);
}

async function deactivate(): Promise<{ success: boolean; error?: string }> {
  pending.clear();
  const key = store.get('license_key');
  if (typeof key !== 'string' || !key) return { success: true };
  try {
    if (!isLocalLicenseRuntime() && key !== DEV_LICENSE_KEY) {
      const installationId = getInstallationId();
      const legacyInstanceId = store.get('license_instance_id');
      if (typeof legacyInstanceId === 'string') await deactivateRemoteLicense(key, installationId, legacyInstanceId);
      else await deactivateRemoteLicense(key, installationId);
    }
    for (const name of [
      'license_key',
      'license_data',
      'license_certificate',
      'license_activation_id',
      'license_certificate_issued',
      'license_validated_at',
      'license_instance_id',
      'license_migration_cache',
      'license_migration_pending',
      'license_migration_rejected'
    ])
      store.delete(name);
    return { success: true };
  } catch (error) {
    return { success: false, error: failure(error).error };
  }
}

export function getStoredLicenseKey(): string | null {
  const key = store.get('license_key');
  return typeof key === 'string' && key && !rejectsLicenseKey(key) ? key : null;
}

export function getStoredLicenseData(): LicenseData | null {
  const key = getStoredLicenseKey();
  if (!key) return null;
  if (isDevTestKey(key)) return devData();
  return localCertificate(key) || legacyCache(key);
}

/** Compatibility API: certificates never age out; missing or invalid certificates still need migration/recovery. */
export function needsRevalidation(): boolean {
  const key = getStoredLicenseKey();
  return !key || (!isDevTestKey(key) && !localCertificate(key));
}

export function formatLicenseKeyForDisplay(licenseKey: string): string {
  return licenseKey.length <= 16
    ? licenseKey
    : `${licenseKey.substring(0, 8)}...${licenseKey.substring(licenseKey.length - 8)}`;
}
