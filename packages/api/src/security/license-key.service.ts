import { Inject, Injectable } from "@nestjs/common";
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

  licenseKeyHmac(key: string): string {
    return licenseKeyHmac(key, this.configuration.licenseKeyHmacPepper);
  }
}
