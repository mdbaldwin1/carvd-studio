export type LicenseApiErrorCode =
  | "invalid_request"
  | "invalid_license"
  | "license_disabled"
  | "license_revoked"
  | "entitlement_inactive"
  | "activation_limit_reached"
  | "activation_not_found"
  | "invalid_certificate"
  | "unknown_signing_key"
  | "device_mismatch"
  | "internal_error";

export interface LicenseApiErrorResponse {
  error: { code: LicenseApiErrorCode; message: string };
  requestId: string;
}

export interface ActivateLicenseRequest {
  licenseKey: string;
  installationId: string;
  deviceName: string;
  legacyInstanceId?: string;
  client?: { version: string; platform: string };
}

export interface ActivateLicenseResponse {
  licenseId: string;
  activationId: string;
  certificate: string;
}

export interface ValidateLicenseRequest {
  licenseKey: string;
  installationId: string;
}

export interface ValidateLicenseResponse {
  valid: true;
  licenseId: string;
  activationId: string;
  entitlements: string[];
}

export interface DeactivateLicenseRequest {
  licenseKey: string;
  installationId: string;
  legacyInstanceId?: string;
}

export interface DeactivateLicenseResponse {
  deactivated: true;
}

export interface LicenseCertificateHeader {
  alg: "EdDSA";
  typ: "carvd-license";
  kid: string;
}

export interface LicenseCertificatePayload {
  version: 1;
  licenseId: string;
  // Lowercase hex SHA-256("carvd-installation-v1\0" + lowercase installation UUID).
  // Public offline binding only; never the private database device HMAC.
  deviceSubject: string;
  entitlements: string[];
  productScope: "carvd-studio:1.x";
  issuedAt: string;
}

export class LicenseSecurityError extends Error {
  constructor(readonly code: LicenseApiErrorCode) {
    super(code);
    this.name = "LicenseSecurityError";
  }
}
