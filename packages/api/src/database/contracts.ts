import type { activations, entitlements, licenses } from "./schema";

export type LicenseRecord = typeof licenses.$inferSelect;
export type EntitlementRecord = Pick<
  typeof entitlements.$inferSelect,
  "status" | "startsAt" | "endsAt"
>;
export interface ActivationMutation {
  keyHmac: string;
  generatedKeyHmac?: string;
  deviceIdHash: string;
  deviceName: string;
  legacyInstanceId?: string;
  at: Date;
}
export type DeactivationMutation = Pick<
  ActivationMutation,
  "keyHmac" | "generatedKeyHmac" | "deviceIdHash" | "at"
> &
  Pick<ActivationMutation, "legacyInstanceId">;
export interface ActivationMutationResult {
  licenseId: string;
  activationId: string;
  customerId: string;
  entitlements: ["desktop_v1"];
  migrationReplacement: boolean;
}
export type ActivationRecord = typeof activations.$inferSelect;
export interface EntitlementReader {
  listEntitlements(
    customerId: string,
    code: "desktop_v1",
  ): Promise<EntitlementRecord[]>;
}

// Raw sensitive values are accepted transiently at the commerce boundary only.
export interface CommerceLicenseSnapshot {
  version: 1;
  provider: "lemonsqueezy" | "stripe" | "manual";
  testMode: boolean;
  // Omission means partial: never infer deletion from webhook/legacy snapshots.
  instanceSnapshot?: {
    source: "provider-export";
    capturedAt: string;
    completeLicenseIds: string[];
  };
  customers: { id: string; email: string; displayName: string }[];
  mappings: {
    productId: string;
    variantId: string;
    productCode: "carvd-studio";
    planCode: "desktop-v1-perpetual";
  }[];
  orders: {
    id: string;
    customerId: string;
    productId: string;
    variantId: string;
    status: "paid" | "refunded" | "disputed" | "void";
    purchasedAt: string;
    refundedAt: string | null;
  }[];
  licenses: {
    id: string;
    orderId: string;
    key: string;
    status: "active" | "disabled" | "revoked";
    activationLimit: number;
    createdAt: string;
    // Omitted/null only for legacy manifests that predate provider version capture.
    sourceUpdatedAt?: string | null;
  }[];
  instances: {
    id: string;
    licenseId: string;
    deviceName: string;
    activatedAt: string;
    deactivatedAt: string | null;
  }[];
}
export interface LegacyLicenseManifest extends CommerceLicenseSnapshot {
  provider: "lemonsqueezy";
}
export type ImportEntity =
  | "customers"
  | "purchases"
  | "entitlements"
  | "licenses"
  | "activations";
export type ImportCounts = Record<ImportEntity, number>;
export interface ImportConflict {
  code:
    | "invalid_manifest"
    | "missing_association"
    | "duplicate_id"
    | "invalid_date"
    | "unknown_mapping"
    | "key_collision"
    | "association_conflict";
  recordId: string;
}
export interface ImportReport {
  mode: "dry-run" | "apply";
  ok: boolean;
  sourceCounts: ImportCounts;
  inserted: ImportCounts;
  updated: ImportCounts;
  skipped: ImportCounts;
  conflicts: ImportConflict[];
  recovery: {
    missingCustomerEmails: number;
    missingLicenseKeys: number;
    mismatchedCustomerEmails: number;
    mismatchedLicenseKeys: number;
  };
  checkedKeyHashes: string[];
}
export interface ProviderLicenseEvent {
  provider: "lemonsqueezy" | "stripe" | "manual";
  eventFingerprint: string;
  eventType: string;
  resourceId: string;
  payloadSha256: string;
  receivedAt: Date;
  mutation:
    | { type: "upsert"; manifest: CommerceLicenseSnapshot }
    | { type: "refund"; providerOrderId: string; at: Date };
}
export interface ProviderEventResult {
  processed: boolean;
}
export class ImportConflictError extends Error {
  readonly code = "import_conflict";
  constructor(readonly report: ImportReport) {
    super("import_conflict");
  }
}
export function isEntitlementActive(
  grant: EntitlementRecord,
  at: Date,
): boolean {
  return (
    Number.isFinite(at.getTime()) &&
    grant.status === "active" &&
    (grant.startsAt === null || grant.startsAt <= at) &&
    (grant.endsAt === null || grant.endsAt > at)
  );
}
