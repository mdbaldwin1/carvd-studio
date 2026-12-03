import type {
  LegacyLicenseManifest,
  ImportConflict,
} from "../../src/database/contracts";

export const invalidLegacyInputs: {
  name: string;
  code: ImportConflict["code"];
  mutate: (source: LegacyLicenseManifest) => void;
}[] = [
  ...(
    [
      ["customers", "id"],
      ["customers", "email"],
      ["customers", "displayName"],
      ["orders", "id"],
      ["orders", "customerId"],
      ["orders", "productId"],
      ["orders", "variantId"],
      ["licenses", "id"],
      ["licenses", "orderId"],
      ["licenses", "key"],
      ["instances", "id"],
      ["instances", "licenseId"],
      ["instances", "deviceName"],
      ["mappings", "productId"],
      ["mappings", "variantId"],
    ] as const
  ).map(([collection, field]) => ({
    name: `NUL in ${collection}.${field}`,
    code: "invalid_manifest" as const,
    mutate(source: LegacyLicenseManifest) {
      const row = source[collection][0] as unknown as Record<string, unknown>;
      row[field] = `${row[field]}\0`;
    },
  })),
  ...(
    [
      ["orders", "purchasedAt"],
      ["orders", "refundedAt"],
      ["licenses", "createdAt"],
      ["licenses", "sourceUpdatedAt"],
      ["instances", "activatedAt"],
      ["instances", "deactivatedAt"],
    ] as const
  ).map(([collection, field]) => ({
    name: `year zero in ${collection}.${field}`,
    code: "invalid_date" as const,
    mutate(source: LegacyLicenseManifest) {
      const row = source[collection][0] as unknown as Record<string, unknown>;
      row[field] = "0000-01-01T00:00:00Z";
    },
  })),
  ...[
    "0000-01-01T00:00:00Z",
    "2026-02-30T00:00:00Z",
    "2026-01-01",
    "2026-01-01T01:00:00+01:00",
    "+010000-01-01T00:00:00Z",
  ].map((value, index) => ({
    name: `unsupported UTC timestamp case ${index}`,
    code: "invalid_date" as const,
    mutate(source: LegacyLicenseManifest) {
      source.licenses[0]!.createdAt = value;
    },
  })),
];
