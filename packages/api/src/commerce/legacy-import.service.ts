import { Inject, Injectable } from "@nestjs/common";
import type {
  LegacyLicenseManifest,
  ImportConflict,
  ImportReport,
} from "../database/contracts";
import { CommerceRepository } from "../database/commerce.repository";
import { normalizeLicenseKey } from "../security/license-key.service";
import {
  isPostgresText,
  isPostgresUtcTimestamp,
} from "../database/postgres-values";
export type LegacyLicenseManifestV1 = LegacyLicenseManifest;
export class ManifestValidationError extends Error {
  constructor(readonly conflicts: ImportConflict[]) {
    super("invalid_legacy_manifest");
  }
}
// JSON:API record IDs are decimal. Never echo arbitrary input or legacy instance UUIDs.
const safeId = (id: unknown) =>
  typeof id === "string" && /^\d{1,30}$/.test(id) ? id : "provider-record";
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const fields = (value: Record<string, unknown>, names: string[]) =>
  Object.keys(value).length === names.length &&
  names.every((name) => Object.hasOwn(value, name));
const identifier = (value: unknown) =>
  typeof value === "string" && /^[a-zA-Z0-9:_-]{1,160}$/.test(value);
const timestamp = isPostgresUtcTimestamp;
export function validateLegacyManifest(
  value: unknown,
): LegacyLicenseManifestV1 {
  const fail = (
    code: ImportConflict["code"],
    id: unknown = "manifest",
  ): never => {
    throw new ManifestValidationError([{ code, recordId: safeId(id) }]);
  };
  const collections = [
    "customers",
    "mappings",
    "orders",
    "licenses",
    "instances",
  ] as const;
  if (
    !object(value) ||
    !fields(value, [
      "version",
      "provider",
      "testMode",
      ...collections,
      ...(Object.hasOwn(value, "instanceSnapshot") ? ["instanceSnapshot"] : []),
    ]) ||
    value.version !== 1 ||
    value.provider !== "lemonsqueezy" ||
    typeof value.testMode !== "boolean"
  )
    fail("invalid_manifest");
  const source = value as Record<string, unknown>;
  const shape = {
    customers: ["id", "email", "displayName"],
    mappings: ["productId", "variantId", "productCode", "planCode"],
    orders: [
      "id",
      "customerId",
      "productId",
      "variantId",
      "status",
      "purchasedAt",
      "refundedAt",
    ],
    licenses: [
      "id",
      "orderId",
      "key",
      "status",
      "activationLimit",
      "createdAt",
    ],
    instances: [
      "id",
      "licenseId",
      "deviceName",
      "activatedAt",
      "deactivatedAt",
    ],
  };
  for (const name of collections) {
    const rows = source[name];
    if (!Array.isArray(rows)) fail("invalid_manifest");
    const seen = new Set<string>();
    for (const row of rows as unknown[]) {
      if (!object(row)) fail("invalid_manifest");
      const entry = row as Record<string, unknown>;
      if (
        Object.values(entry).some(
          (value) => typeof value === "string" && !isPostgresText(value),
        )
      )
        fail("invalid_manifest");
      const names =
        name === "licenses" && Object.hasOwn(entry, "sourceUpdatedAt")
          ? [...shape[name], "sourceUpdatedAt"]
          : shape[name];
      if (!fields(entry, names)) fail("invalid_manifest");
      const id =
        name === "mappings"
          ? JSON.stringify([entry.productId, entry.variantId])
          : entry.id;
      if (name !== "mappings" && !identifier(id)) fail("invalid_manifest");
      if (seen.has(id as string))
        fail("duplicate_id", name === "instances" ? undefined : id);
      seen.add(id as string);
    }
  }
  const manifest = globalThis.structuredClone(value) as LegacyLicenseManifestV1;
  if (manifest.instanceSnapshot !== undefined) {
    const snapshot = manifest.instanceSnapshot;
    if (
      !object(snapshot) ||
      !fields(snapshot, ["source", "capturedAt", "completeLicenseIds"]) ||
      snapshot.source !== "provider-export" ||
      !timestamp(snapshot.capturedAt) ||
      !Array.isArray(snapshot.completeLicenseIds) ||
      new Set(snapshot.completeLicenseIds).size !==
        snapshot.completeLicenseIds.length ||
      snapshot.completeLicenseIds.some(
        (id) => !manifest.licenses.some((license) => license.id === id),
      )
    )
      fail("invalid_manifest");
  }
  const date = (value: unknown, id: string, nullable = false) => {
    if (!(nullable && value === null) && !timestamp(value))
      fail("invalid_date", id);
  };
  for (const row of manifest.customers) {
    if (
      typeof row.email !== "string" ||
      !row.email.trim() ||
      typeof row.displayName !== "string"
    )
      fail("invalid_manifest", row.id);
  }
  const mappings = new Set<string>();
  for (const row of manifest.mappings) {
    if (
      !identifier(row.productId) ||
      !identifier(row.variantId) ||
      row.productCode !== "carvd-studio" ||
      row.planCode !== "desktop-v1-perpetual"
    )
      fail("unknown_mapping");
    mappings.add(JSON.stringify([row.productId, row.variantId]));
  }
  for (const row of manifest.orders) {
    if ((row.status as string) === "partial_refund") {
      row.status = "paid";
      row.refundedAt = null;
    }
    if (!manifest.customers.some((customer) => customer.id === row.customerId))
      fail("missing_association", row.id);
    if (!mappings.has(JSON.stringify([row.productId, row.variantId])))
      fail("unknown_mapping", row.id);
    if (!["paid", "refunded", "disputed", "void"].includes(row.status))
      fail("invalid_manifest", row.id);
    date(row.purchasedAt, row.id);
    date(row.refundedAt, row.id, true);
  }
  const keys = new Set<string>();
  for (const row of manifest.licenses) {
    if (!manifest.orders.some((order) => order.id === row.orderId))
      fail("missing_association", row.id);
    if (
      !Number.isInteger(row.activationLimit) ||
      row.activationLimit < 1 ||
      row.activationLimit > 2147483647 ||
      !["active", "disabled", "revoked"].includes(row.status)
    )
      fail("invalid_manifest", row.id);
    date(row.createdAt, row.id);
    if (row.sourceUpdatedAt !== undefined && row.sourceUpdatedAt !== null)
      date(row.sourceUpdatedAt, row.id);
    try {
      row.key = normalizeLicenseKey(row.key);
    } catch {
      fail("invalid_manifest", row.id);
    }
    if (keys.has(row.key)) fail("key_collision", row.id);
    keys.add(row.key);
  }
  for (const row of manifest.instances) {
    if (!manifest.licenses.some((license) => license.id === row.licenseId))
      fail("missing_association");
    if (typeof row.deviceName !== "string") fail("invalid_manifest");
    date(row.activatedAt, "instance");
    date(row.deactivatedAt, "instance", true);
  }
  return manifest;
}
export type ReconciliationReport = Omit<ImportReport, "checkedKeyHashes">;
@Injectable()
export class LegacyImportService {
  constructor(
    @Inject(CommerceRepository) private readonly repository: CommerceRepository,
  ) {}
  async import(
    value: unknown,
    mode: "dry-run" | "apply",
    testMode: boolean,
  ): Promise<ReconciliationReport> {
    const manifest = validateLegacyManifest(value);
    if (manifest.testMode !== testMode) throw new Error("legacy_mode_mismatch");
    const report = await this.repository.applyLegacyManifest(manifest, mode);
    return {
      mode: report.mode,
      ok:
        report.ok &&
        Object.values(report.recovery).every((count) => count === 0),
      sourceCounts: report.sourceCounts,
      recovery: report.recovery,
      inserted: report.inserted,
      updated: report.updated,
      skipped: report.skipped,
      conflicts: report.conflicts
        .map((conflict) => ({
          code: conflict.code,
          recordId: safeId(conflict.recordId),
        }))
        .sort(
          (a, b) =>
            a.code.localeCompare(b.code) ||
            a.recordId.localeCompare(b.recordId),
        ),
    };
  }
}
