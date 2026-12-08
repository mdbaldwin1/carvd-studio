import { Inject, Injectable } from "@nestjs/common";
import { isGeneratedLicenseKey } from "../licensing/license-key-generator";
import { createHmac } from "node:crypto";
import { Configuration } from "../config/configuration";
import { LicenseSecurityError } from "../licensing/contracts/license.contracts";

export function normalizeLicenseKey(key: string): string {
  if (typeof key !== "string")
    throw new LicenseSecurityError("invalid_license");
  const normalized = key.replace(/^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g, "");
  if (normalized.length === 0)
    throw new LicenseSecurityError("invalid_license");
  return normalized;
}

export function licenseKeyHmac(key: string, pepper: string): string {
  const normalized = normalizeLicenseKey(key);
  if (typeof pepper !== "string" || pepper.length === 0)
    throw new LicenseSecurityError("internal_error");
  return createHmac("sha256", pepper).update(normalized, "utf8").digest("hex");
}

@Injectable()
export class LicenseKeyService {
  constructor(
    @Inject(Configuration) private readonly configuration: Configuration,
  ) {}

  lookup(key: string): { keyHmac: string; generatedKeyHmac?: string } {
    const exact = normalizeLicenseKey(key);
    const keyHmac = this.licenseKeyHmac(exact);
    if (exact === exact.toUpperCase() || !isGeneratedLicenseKey(exact))
      return { keyHmac };
    return {
      keyHmac,
      generatedKeyHmac: this.licenseKeyHmac(exact.toUpperCase()),
    };
  }

  licenseKeyHmac(key: string): string {
    return licenseKeyHmac(key, this.configuration.licenseKeyHmacPepper);
  }
}
