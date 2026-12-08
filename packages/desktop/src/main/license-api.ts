import { app } from 'electron';
import { DEV_LICENSE_KEY, isLocalLicenseRuntime, isLicenseFixtureRuntime } from './runtimeMode';

export interface RemoteActivation {
  licenseId: string;
  activationId: string;
  certificate: string;
}
export interface RemoteValidation {
  valid: true;
  licenseId: string;
  activationId: string;
  entitlements: string[];
}

// API contract codes only; locally generated transport errors are never server authority.
const apiErrorCodes = new Set([
  'invalid_request',
  'invalid_license',
  'license_disabled',
  'license_revoked',
  'entitlement_inactive',
  'activation_limit_reached',
  'activation_not_found',
  'invalid_certificate',
  'unknown_signing_key',
  'device_mismatch',
  'internal_error'
]);

const messages: Readonly<Record<string, string>> = {
  local_runtime: 'Remote licensing is unavailable for this runtime or key.',
  invalid_request: 'The licensing request could not be accepted.',
  invalid_license: 'License key was not recognized.',
  license_disabled: 'This license is disabled. Please contact support.',
  license_revoked: 'This license has been revoked. Please contact support.',
  entitlement_inactive: 'This license does not grant desktop access.',
  activation_limit_reached:
    'The activation limit has been reached. Deactivate another installation or contact support.',
  activation_not_found: 'This installation needs license activation.',
  invalid_certificate: 'The license certificate could not be verified.',
  unknown_signing_key: 'The license certificate uses an unknown signing key. Please update Carvd Studio.',
  device_mismatch: 'The license certificate belongs to another installation.',
  invalid_configuration: 'The licensing service address must be a valid HTTPS URL.',
  invalid_response: 'The licensing service returned an unexpected response. Please try again.',
  service_unavailable: 'The licensing service is temporarily unavailable. Please try again later.',
  network_error: 'Unable to reach the licensing service. Please try again when connected.',
  timeout: 'The licensing request timed out. Please try again when connected.'
};

export class LicenseApiError extends Error {
  constructor(
    readonly code: string,
    readonly unavailable = false
  ) {
    super(messages[code] || messages.invalid_response);
    this.name = 'LicenseApiError';
  }
}

function apiBaseUrl(): string {
  const override = !app.isPackaged && import.meta.env.MAIN_VITE_LICENSE_API_URL;
  try {
    const url = new URL(override || 'https://api.carvd-studio.com/v1');
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error();
    return url.toString().replace(/\/$/, '');
  } catch {
    throw new LicenseApiError('invalid_configuration', true);
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fields(value: Record<string, unknown>, names: string[]): boolean {
  return Object.keys(value).sort().join(',') === names.sort().join(',');
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

async function request<T>(
  operation: string,
  payload: { licenseKey: string; [key: string]: unknown },
  accepts: (body: unknown) => boolean
): Promise<T> {
  if (isLocalLicenseRuntime() || payload.licenseKey.trim() === DEV_LICENSE_KEY) {
    throw new LicenseApiError('local_runtime');
  }
  const base = apiBaseUrl();
  if (isLicenseFixtureRuntime() && new URL(base).hostname !== '127.0.0.1') {
    throw new LicenseApiError('invalid_configuration');
  }
  const url = `${base}/licenses/${operation}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    if ([408, 429].includes(response.status) || response.status >= 500)
      throw new LicenseApiError('service_unavailable', true);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new LicenseApiError(controller.signal.aborted ? 'timeout' : 'invalid_response', true);
    }
    if (!response.ok) {
      if (
        !object(body) ||
        !fields(body, ['error', 'requestId']) ||
        !object(body.error) ||
        !fields(body.error, ['code', 'message']) ||
        !nonempty(body.error.code) ||
        !apiErrorCodes.has(body.error.code) ||
        !nonempty(body.error.message) ||
        !body.error.message.trim() ||
        typeof body.requestId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(body.requestId)
      ) {
        throw new LicenseApiError('invalid_response', true);
      }
      // Ignore the supplied generic message; only the validated code selects trusted local copy.
      const unavailable = body.error.code === 'internal_error';
      throw new LicenseApiError(unavailable ? 'service_unavailable' : body.error.code, unavailable);
    }
    if (!accepts(body)) throw new LicenseApiError('invalid_response', true);
    return body as T;
  } catch (error) {
    if (error instanceof LicenseApiError) throw error;
    // Never surface fetch exceptions or response bodies: either can contain the request credentials.
    throw new LicenseApiError(controller.signal.aborted ? 'timeout' : 'network_error', true);
  } finally {
    clearTimeout(timer);
  }
}

export function activateRemoteLicense(
  licenseKey: string,
  installationId: string,
  legacyInstanceId?: string
): Promise<RemoteActivation> {
  return request(
    'activate',
    {
      licenseKey,
      installationId,
      deviceName: `Carvd Studio (${process.platform})`,
      ...(legacyInstanceId ? { legacyInstanceId } : {}),
      client: { version: app.getVersion(), platform: process.platform }
    },
    (body) =>
      object(body) &&
      fields(body, ['licenseId', 'activationId', 'certificate']) &&
      nonempty(body.licenseId) &&
      nonempty(body.activationId) &&
      nonempty(body.certificate) &&
      body.certificate.length <= 16384
  );
}

export function validateRemoteLicense(licenseKey: string, installationId: string): Promise<RemoteValidation> {
  return request(
    'validate',
    { licenseKey, installationId },
    (body) =>
      object(body) &&
      fields(body, ['valid', 'licenseId', 'activationId', 'entitlements']) &&
      body.valid === true &&
      nonempty(body.licenseId) &&
      nonempty(body.activationId) &&
      Array.isArray(body.entitlements) &&
      body.entitlements.every((entry) => typeof entry === 'string') &&
      body.entitlements.includes('desktop_v1')
  );
}

export function deactivateRemoteLicense(
  licenseKey: string,
  installationId: string,
  legacyInstanceId?: string
): Promise<{ deactivated: true }> {
  return request(
    'deactivate',
    { licenseKey, installationId, ...(legacyInstanceId ? { legacyInstanceId } : {}) },
    (body) => object(body) && fields(body, ['deactivated']) && body.deactivated === true
  );
}
