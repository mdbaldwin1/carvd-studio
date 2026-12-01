import { createHmac, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Configuration } from "../config/configuration";
import type { ActivationMutationResult } from "../database/contracts";
import { LicenseRepository } from "../database/license.repository";
import { CertificateService } from "../security/certificate.service";
import { LicenseKeyService } from "../security/license-key.service";
import { verifyTestCertificate } from "../../test/helpers/certificate-verifier";
import { LicenseSecurityError } from "./contracts/license.contracts";
import { LicensingService } from "./licensing.service";

const keys = generateKeyPairSync("ed25519");
const installationId = "991e3058-70f6-4d37-81af-50ba9bff07cc";
const input = {
  licenseKey: " Test-Key ",
  installationId,
  deviceName: "Workbench",
};
const at = new Date("2026-11-16T12:00:00.000Z");
const license = {
  id: "license-id",
  customerId: "private-customer-id",
  entitlementId: "grant-id",
  keyHmac: "a".repeat(64),
  keyLastFour: "-Key",
  activationLimit: 1,
  status: "active",
  source: "manual",
  sourceLicenseId: null,
  migrationReplacementUsedAt: null,
  createdAt: at,
  updatedAt: at,
} as const;
const grant = {
  id: "grant-id",
  customerId: license.customerId,
  code: "desktop_v1",
  status: "active",
  startsAt: null,
  endsAt: null,
  sourceType: "manual",
  sourceId: "source-id",
} as const;

describe("licensing service boundary", () => {
  const repository = {
    activateAndIssueCertificate: vi.fn(),
    findLicenseForValidation: vi.fn(),
    listEntitlements: vi.fn(),
    findActiveInstallation: vi.fn(),
    deactivateInstallation: vi.fn(),
  };
  function mockIssuedActivation(result: ActivationMutationResult) {
    repository.activateAndIssueCertificate.mockImplementation(
      async (_input, sign) => ({
        licenseId: result.licenseId,
        activationId: result.activationId,
        certificate: sign(result),
      }),
    );
  }
  let service: LicensingService;
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(at);
    vi.stubEnv("LICENSE_KEY_HMAC_PEPPER", "synthetic-key-pepper");
    vi.stubEnv("DEVICE_ID_HMAC_PEPPER", "synthetic-device-pepper");
    vi.stubEnv("LICENSE_SIGNING_KEY_ID", "test-key");
    vi.stubEnv(
      "LICENSE_SIGNING_PRIVATE_KEY",
      keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    );
    const configuration = new Configuration();
    service = new LicensingService(
      repository as unknown as LicenseRepository,
      new LicenseKeyService(configuration),
      new CertificateService(configuration),
      configuration,
    );
    mockIssuedActivation({
      licenseId: license.id,
      activationId: "activation-id",
      customerId: license.customerId,
      entitlements: ["desktop_v1"],
      migrationReplacement: false,
    });
    repository.findLicenseForValidation.mockResolvedValue(license);
    repository.listEntitlements.mockResolvedValue([grant]);
    repository.findActiveInstallation.mockResolvedValue({
      id: "activation-id",
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("hashes the key and installation with separate peppers and signs a perpetual device certificate", async () => {
    const result = await service.activate(input);
    const databaseHash = createHmac("sha256", "synthetic-device-pepper")
      .update(installationId)
      .digest("hex");
    const subject =
      "8787a3dfc27016efec737a468c8a1a92491710e26cb22524f08026f5622033c0";
    expect(repository.activateAndIssueCertificate).toHaveBeenCalledWith(
      {
        keyHmac: createHmac("sha256", "synthetic-key-pepper")
          .update("Test-Key")
          .digest("hex"),
        deviceIdHash: databaseHash,
        deviceName: "Workbench",
        at,
      },
      expect.any(Function),
    );
    expect(Object.keys(result).sort()).toEqual([
      "activationId",
      "certificate",
      "licenseId",
    ]);
    expect(
      verifyTestCertificate(
        result.certificate,
        { "test-key": keys.publicKey },
        subject,
      ),
    ).toEqual({
      version: 1,
      licenseId: license.id,
      deviceSubject: subject,
      entitlements: ["desktop_v1"],
      productScope: "carvd-studio:1.x",
      issuedAt: at.toISOString(),
    });
    expect(JSON.stringify(result)).not.toContain(license.customerId);
    expect(result.certificate).not.toContain(databaseHash);
    expect(subject).not.toBe(databaseHash);
  });

  it.each([
    [
      "991E3058-70F6-4D37-81AF-50BA9BFF07CC",
      "8787a3dfc27016efec737a468c8a1a92491710e26cb22524f08026f5622033c0",
    ],
    [
      "271376e6-f9fe-43b5-89fd-29a9579d777c",
      "eeae11f2c7ae3bf25b494facfb28e76c5045dbf1807ca90f13d99dc871a8fe22",
    ],
  ])(
    "signs the public installation-binding vector for %s",
    async (id, expected) => {
      const result = await service.activate({ ...input, installationId: id });
      const payload = verifyTestCertificate(
        result.certificate,
        { "test-key": keys.publicKey },
        expected,
      );
      expect(payload.deviceSubject).toBe(expected);
      const mutation = repository.activateAndIssueCertificate.mock.calls[0]![0];
      expect(mutation.deviceIdHash).not.toBe(payload.deviceSubject);
      expect(mutation.deviceIdHash).toBe(
        createHmac("sha256", "synthetic-device-pepper")
          .update(id.toLowerCase())
          .digest("hex"),
      );
    },
  );

  it("forwards migration evidence to the atomic repository without disclosing replacement internals", async () => {
    mockIssuedActivation({
      licenseId: license.id,
      activationId: "migrated-id",
      customerId: license.customerId,
      entitlements: ["desktop_v1"],
      migrationReplacement: true,
    });
    const result = await service.activate({
      ...input,
      legacyInstanceId: "opaque-instance",
    });
    expect(result.activationId).toBe("migrated-id");
    expect(repository.activateAndIssueCertificate).toHaveBeenCalledWith(
      expect.objectContaining({ legacyInstanceId: "opaque-instance" }),
      expect.any(Function),
    );
    expect(result).not.toHaveProperty("migrationReplacement");
  });

  it.each([
    "invalid_license",
    "license_disabled",
    "license_revoked",
    "entitlement_inactive",
    "activation_limit_reached",
  ] as const)(
    "preserves the repository's %s machine code without signing",
    async (code) => {
      repository.activateAndIssueCertificate.mockRejectedValue(
        new LicenseSecurityError(code),
      );
      vi.stubEnv("LICENSE_SIGNING_PRIVATE_KEY", "invalid-signing-material");
      await expect(service.activate(input)).rejects.toMatchObject({ code });
    },
  );

  it("returns existing activation identity and entitlements without customer disclosure", async () => {
    expect(await service.validate(input)).toEqual({
      valid: true,
      licenseId: license.id,
      activationId: "activation-id",
      entitlements: ["desktop_v1"],
    });
  });

  it.each(["disabled", "revoked"] as const)(
    "rejects a %s license during online validation",
    async (status) => {
      repository.findLicenseForValidation.mockResolvedValue({
        ...license,
        status,
      });
      await expect(service.validate(input)).rejects.toMatchObject({
        code: `license_${status}`,
      });
    },
  );

  it("rejects unknown licenses and unregistered installations", async () => {
    repository.findLicenseForValidation.mockResolvedValueOnce(null);
    await expect(service.validate(input)).rejects.toMatchObject({
      code: "invalid_license",
    });
    repository.findActiveInstallation.mockResolvedValueOnce(null);
    await expect(service.validate(input)).rejects.toMatchObject({
      code: "activation_not_found",
    });
  });

  it.each([
    { grants: [{ ...grant, endsAt: at }] },
    { grants: [{ ...grant, startsAt: new Date(at.getTime() + 1) }] },
    { grants: [{ ...grant, status: "revoked" }] },
    { grants: [{ ...grant, id: "unrelated-grant" }] },
    { grants: [] },
  ])(
    "does not authorize an inactive or unrelated entitlement: %j",
    async ({ grants }) => {
      repository.listEntitlements.mockResolvedValue(grants);
      await expect(service.validate(input)).rejects.toMatchObject({
        code: "entitlement_inactive",
      });
    },
  );

  it("deactivates idempotently without revealing whether a license or device exists", async () => {
    repository.deactivateInstallation
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const deactivation = { ...input, legacyInstanceId: "opaque-instance" };
    expect(await service.deactivate(deactivation)).toEqual({
      deactivated: true,
    });
    expect(await service.deactivate(deactivation)).toEqual({
      deactivated: true,
    });
    const mutation = repository.deactivateInstallation.mock.calls[0]![0];
    expect(mutation).toEqual({
      keyHmac: expect.stringMatching(/^[a-f0-9]{64}$/),
      deviceIdHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      legacyInstanceId: "opaque-instance",
      at,
    });
    expect(JSON.stringify(mutation)).not.toContain(installationId);
  });
});
