import { verify, type KeyObject } from "node:crypto";
import {
  LicenseSecurityError,
  type LicenseCertificatePayload,
} from "../../src/licensing/contracts/license.contracts";

// Independent test consumer. Desktop verification is implemented in its own task.
export function verifyTestCertificate(
  compact: string,
  publicKeys: Readonly<Record<string, KeyObject>>,
  deviceSubject: string,
): LicenseCertificatePayload {
  try {
    const parts = compact.split(".");
    if (
      parts.length !== 3 ||
      parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))
    ) {
      throw new LicenseSecurityError("invalid_certificate");
    }
    const [encodedHeader, encodedPayload, encodedSignature] = parts as [
      string,
      string,
      string,
    ];
    for (const part of parts) {
      if (Buffer.from(part, "base64url").toString("base64url") !== part)
        throw new LicenseSecurityError("invalid_certificate");
    }
    const header = JSON.parse(
      Buffer.from(encodedHeader, "base64url").toString("utf8"),
    );
    if (
      header?.alg !== "EdDSA" ||
      header?.typ !== "carvd-license" ||
      typeof header.kid !== "string"
    ) {
      throw new LicenseSecurityError("invalid_certificate");
    }
    const key = Object.hasOwn(publicKeys, header.kid)
      ? publicKeys[header.kid]
      : undefined;
    if (!key) throw new LicenseSecurityError("unknown_signing_key");
    if (
      !verify(
        null,
        Buffer.from(`${encodedHeader}.${encodedPayload}`),
        key,
        Buffer.from(encodedSignature, "base64url"),
      )
    ) {
      throw new LicenseSecurityError("invalid_certificate");
    }
    const payload = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8"),
    );
    if (
      payload?.version !== 1 ||
      typeof payload.licenseId !== "string" ||
      typeof payload.deviceSubject !== "string" ||
      !Array.isArray(payload.entitlements) ||
      !payload.entitlements.every(
        (entry: unknown) => typeof entry === "string",
      ) ||
      payload.productScope !== "carvd-studio:1.x" ||
      typeof payload.issuedAt !== "string" ||
      !Number.isFinite(Date.parse(payload.issuedAt))
    )
      throw new LicenseSecurityError("invalid_certificate");
    if (payload.deviceSubject !== deviceSubject)
      throw new LicenseSecurityError("device_mismatch");
    return payload as LicenseCertificatePayload;
  } catch (error) {
    if (error instanceof LicenseSecurityError) throw error;
    throw new LicenseSecurityError("invalid_certificate");
  }
}
