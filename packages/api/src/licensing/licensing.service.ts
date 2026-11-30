import { Inject, Injectable } from "@nestjs/common";
import { createHash, createHmac } from "node:crypto";
import { Configuration } from "../config/configuration";
import { isEntitlementActive } from "../database/contracts";
import { LicenseRepository } from "../database/license.repository";
import { CertificateService } from "../security/certificate.service";
import { LicenseKeyService } from "../security/license-key.service";
import {
  LicenseSecurityError,
  type ActivateLicenseRequest,
  type ActivateLicenseResponse,
  type ValidateLicenseRequest,
  type ValidateLicenseResponse,
  type DeactivateLicenseRequest,
  type DeactivateLicenseResponse,
} from "./contracts/license.contracts";

@Injectable()
export class LicensingService {
  constructor(
    @Inject(LicenseRepository) private readonly repository: LicenseRepository,
    @Inject(LicenseKeyService) private readonly keys: LicenseKeyService,
    @Inject(CertificateService)
    private readonly certificates: CertificateService,
    @Inject(Configuration) private readonly configuration: Configuration,
  ) {}

  private identity(request: ValidateLicenseRequest) {
    return {
      ...this.keys.lookup(request.licenseKey),
      deviceIdHash: createHmac("sha256", this.configuration.deviceIdHmacPepper)
        .update(request.installationId.toLowerCase(), "utf8")
        .digest("hex"),
      at: new Date(),
    };
  }

  async activate(
    request: ActivateLicenseRequest,
  ): Promise<ActivateLicenseResponse> {
    const identity = this.identity(request);
    const result = await this.repository.activateInstallation({
      ...identity,
      deviceName: request.deviceName,
      ...(request.legacyInstanceId === undefined
        ? {}
        : { legacyInstanceId: request.legacyInstanceId }),
    });
    return {
      licenseId: result.licenseId,
      activationId: result.activationId,
      certificate: this.certificates.signCertificate({
        version: 1,
        licenseId: result.licenseId,
        deviceSubject: createHash("sha256")
          .update(
            `carvd-installation-v1\0${request.installationId.toLowerCase()}`,
            "utf8",
          )
          .digest("hex"),
        entitlements: result.entitlements,
        productScope: "carvd-studio:1.x",
        issuedAt: identity.at.toISOString(),
      }),
    };
  }

  async validate(
    request: ValidateLicenseRequest,
  ): Promise<ValidateLicenseResponse> {
    const identity = this.identity(request);
    const license = await this.repository.findLicenseForValidation(
      identity.keyHmac,
      identity.generatedKeyHmac,
    );
    if (!license) throw new LicenseSecurityError("invalid_license");
    if (license.status !== "active")
      throw new LicenseSecurityError(
        license.status === "disabled" ? "license_disabled" : "license_revoked",
      );
    const grants = await this.repository.listEntitlements(
      license.customerId,
      "desktop_v1",
    );
    if (
      !grants.some(
        (grant) =>
          grant.id === license.entitlementId &&
          isEntitlementActive(grant, identity.at),
      )
    )
      throw new LicenseSecurityError("entitlement_inactive");
    const activation = await this.repository.findActiveInstallation(
      license.id,
      identity.deviceIdHash,
    );
    if (!activation) throw new LicenseSecurityError("activation_not_found");
    return {
      valid: true,
      licenseId: license.id,
      activationId: activation.id,
      entitlements: ["desktop_v1"],
    };
  }

  async deactivate(
    request: DeactivateLicenseRequest,
  ): Promise<DeactivateLicenseResponse> {
    await this.repository.deactivateInstallation({
      ...this.identity(request),
      ...(request.legacyInstanceId === undefined
        ? {}
        : { legacyInstanceId: request.legacyInstanceId }),
    });
    return { deactivated: true };
  }
}
