import { NestFactory } from "@nestjs/core";
import { ConfigurationError } from "../config/configuration";
import { CommerceModule } from "./commerce.module";
import { sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  LegacyImportService,
  validateLegacyManifest,
  ManifestValidationError,
} from "./legacy-import.service";
import { integrationContext } from "../../test/integration/database-helper";
import { invalidLegacyInputs } from "../../test/fixtures/invalid-legacy-inputs";

const fixture = () =>
  JSON.parse(
    readFileSync(
      resolve(__dirname, "../../test/fixtures/legacy-manifest.v1.json"),
      "utf8",
    ),
  );

describe("normalized legacy manifest", () => {
  it.each(invalidLegacyInputs)(
    "rejects $name before persistence",
    ({ mutate }) => {
      const source = fixture();
      mutate(source);
      expect(() => validateLegacyManifest(source)).toThrow(
        ManifestValidationError,
      );
    },
  );
  it("rejects year zero in complete-export timestamps", () => {
    const source = fixture();
    source.instanceSnapshot = {
      source: "provider-export",
      capturedAt: "0000-01-01T00:00:00Z",
      completeLicenseIds: ["501"],
    };
    expect(() => validateLegacyManifest(source)).toThrow(
      ManifestValidationError,
    );
  });
  it("accepts an explicit complete export scope and rejects invalid or foreign scope IDs", () => {
    const source = fixture();
    source.instanceSnapshot = {
      source: "provider-export",
      capturedAt: "2026-02-01T00:00:00Z",
      completeLicenseIds: ["501"],
    };
    expect(validateLegacyManifest(source)).toHaveProperty(
      "instanceSnapshot",
      source.instanceSnapshot,
    );
    for (const scope of [["missing"], ["501", "501"]]) {
      source.instanceSnapshot.completeLicenseIds = scope;
      expect(() => validateLegacyManifest(source)).toThrow(
        ManifestValidationError,
      );
    }
  });
  it.each([0, -1, 1.5, 2147483648, Number.MAX_SAFE_INTEGER])(
    "rejects activation limit %s before dry-run persistence",
    (limit) => {
      const source = fixture();
      source.licenses[0].activationLimit = limit;
      expect(() => validateLegacyManifest(source)).toThrow(
        ManifestValidationError,
      );
    },
  );
  it("accepts the PostgreSQL integer upper bound", () => {
    const source = fixture();
    source.licenses[0].activationLimit = 2147483647;
    expect(validateLegacyManifest(source).licenses[0]!.activationLimit).toBe(
      2147483647,
    );
  });
  it("normalizes partial refunds while preserving perpetual access", () => {
    const source = fixture();
    source.orders[0].status = "partial_refund";
    source.orders[0].refundedAt = "2026-02-01T00:00:00Z";
    expect(validateLegacyManifest(source).orders[0]).toMatchObject({
      status: "paid",
      refundedAt: null,
    });
  });
  it("accepts optional provider update timestamps without losing microseconds", () => {
    const source = fixture();
    source.licenses[0].sourceUpdatedAt = "2026-02-01T00:00:00.123456Z";
    expect(validateLegacyManifest(source).licenses[0]).toMatchObject({
      sourceUpdatedAt: "2026-02-01T00:00:00.123456Z",
    });
    source.licenses[0].sourceUpdatedAt = "2026-02-30T00:00:00Z";
    expect(() => validateLegacyManifest(source)).toThrow(
      ManifestValidationError,
    );
    delete source.licenses[0].sourceUpdatedAt;
    expect(validateLegacyManifest(source).licenses).toHaveLength(1);
  });
  it("preserves case and non-ASCII bytes while trimming only ASCII edges", () => {
    const source = fixture();
    source.licenses[0].key = "\t AbC\u00a0 \n";
    source.licenses.push({
      ...source.licenses[0],
      id: "502",
      key: "abc\u00a0",
    });
    expect(
      validateLegacyManifest(source).licenses.map((row) => row.key),
    ).toEqual(["AbC\u00a0", "abc\u00a0"]);
    expect(source.licenses[0].key).toBe("\t AbC\u00a0 \n");
  });
  it.each(["disabled", "revoked"])(
    "preserves the %s license status",
    (status) => {
      const source = fixture();
      source.licenses[0].status = status;
      expect(validateLegacyManifest(source).licenses[0]!.status).toBe(status);
    },
  );
  it.each([
    [
      "missing customer",
      (m: ReturnType<typeof fixture>) => {
        m.orders[0].customerId = "404";
      },
      "missing_association",
    ],
    [
      "missing order",
      (m: ReturnType<typeof fixture>) => {
        m.licenses[0].orderId = "404";
      },
      "missing_association",
    ],
    [
      "missing license",
      (m: ReturnType<typeof fixture>) => {
        m.instances[0].licenseId = "404";
      },
      "missing_association",
    ],
    [
      "invalid date",
      (m: ReturnType<typeof fixture>) => {
        m.licenses[0].createdAt = "2026-02-30T00:00:00Z";
      },
      "invalid_date",
    ],
    [
      "date without timezone",
      (m: ReturnType<typeof fixture>) => {
        m.orders[0].purchasedAt = "2026-01-01";
      },
      "invalid_date",
    ],
    [
      "duplicate id",
      (m: ReturnType<typeof fixture>) => {
        m.customers.push(m.customers[0]);
      },
      "duplicate_id",
    ],
    [
      "trim collision",
      (m: ReturnType<typeof fixture>) => {
        m.licenses.push({
          ...m.licenses[0],
          id: "502",
          key: "  SYNTHETIC-Case-Key\t",
        });
      },
      "key_collision",
    ],
    [
      "unknown mapping",
      (m: ReturnType<typeof fixture>) => {
        m.orders[0].variantId = "404";
      },
      "unknown_mapping",
    ],
    [
      "invalid product code",
      (m: ReturnType<typeof fixture>) => {
        m.mappings[0].productCode = "other";
      },
      "unknown_mapping",
    ],
    [
      "zero limit",
      (m: ReturnType<typeof fixture>) => {
        m.licenses[0].activationLimit = 0;
      },
      "invalid_manifest",
    ],
    [
      "unknown field",
      (m: ReturnType<typeof fixture>) => {
        m.secret = "do-not-log";
      },
      "invalid_manifest",
    ],
    [
      "null row",
      (m: ReturnType<typeof fixture>) => {
        m.customers[0] = null;
      },
      "invalid_manifest",
    ],
  ])("rejects %s with safe diagnostics", (_name, mutate, code) => {
    const source = fixture();
    mutate(source);
    try {
      validateLegacyManifest(source);
      throw new Error("accepted");
    } catch (error) {
      expect(error).toBeInstanceOf(ManifestValidationError);
      expect((error as ManifestValidationError).conflicts).toEqual(
        expect.arrayContaining([expect.objectContaining({ code })]),
      );
      const diagnostic = JSON.stringify(error);
      expect(diagnostic).not.toContain("SYNTHETIC-Case-Key");
      expect(diagnostic).not.toContain("synthetic@example.invalid");
      expect(diagnostic).not.toContain("synthetic-provider-instance");
    }
  });
  it.each([null, [], {}, { version: 2 }])(
    "rejects malformed top-level input",
    (input) => {
      expect(() => validateLegacyManifest(input)).toThrow(
        ManifestValidationError,
      );
    },
  );
});

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "legacy reconciliation with real persistence",
  () => {
    it.each([
      { mode: "dry-run", empty: true },
      { mode: "apply", empty: true },
      { mode: "dry-run", empty: false },
    ] as const)(
      "requires recovery configuration before $mode with empty=$empty",
      async ({ mode, empty }) => {
        const context = await integrationContext();
        vi.stubEnv("FIELD_ENCRYPTION_ACTIVE_VERSION", undefined);
        vi.stubEnv("FIELD_ENCRYPTION_KEY_RING", undefined);
        vi.stubEnv("DATABASE_URL", context.databaseUrl);
        const app = await NestFactory.createApplicationContext(CommerceModule, {
          logger: false,
        });
        try {
          await context.reset();
          const source = fixture();
          if (empty) {
            for (const name of [
              "licenses",
              "orders",
              "customers",
              "instances",
              "mappings",
            ])
              source[name] = [];
          }
          await expect(
            app.get(LegacyImportService).import(source, mode, true),
          ).rejects.toThrow(ConfigurationError);
        } finally {
          await app.close();
          await context.close();
          vi.unstubAllEnvs();
        }
      },
    );
    it("reports recovery gaps outside a partial manifest through the redacted operator report", async () => {
      const context = await integrationContext();
      try {
        await context.reset();
        const service = new LegacyImportService(context.commerce);
        await service.import(fixture(), "apply", true);
        await context.db.execute(sql`delete from license_secrets`);
        const source = fixture();
        for (const name of [
          "licenses",
          "orders",
          "customers",
          "instances",
          "mappings",
        ])
          source[name] = [];
        const report = await service.import(source, "dry-run", true);
        expect(report.ok).toBe(false);
        expect(report.recovery).toEqual({
          missingCustomerEmails: 0,
          missingLicenseKeys: 1,
          mismatchedCustomerEmails: 0,
          mismatchedLicenseKeys: 0,
        });
        expect(JSON.stringify(report)).not.toMatch(
          /SYNTHETIC|example.invalid|checkedKeyHashes/,
        );
      } finally {
        await context.close();
      }
    });
    it("dry-runs without writes, applies twice without duplicates, and returns counts only", async () => {
      const context = await integrationContext();
      try {
        await context.reset();
        const service = new LegacyImportService(context.commerce);
        const dry = await service.import(fixture(), "dry-run", true);
        expect(dry.inserted).toEqual({
          customers: 1,
          purchases: 1,
          entitlements: 1,
          licenses: 1,
          activations: 1,
        });
        const first = await service.import(fixture(), "apply", true);
        expect(first.inserted).toEqual(dry.inserted);
        const second = await service.import(fixture(), "apply", true);
        expect(second.inserted).toEqual({
          customers: 0,
          purchases: 0,
          entitlements: 0,
          licenses: 0,
          activations: 0,
        });
        expect(second.skipped).toEqual(first.inserted);
        expect(second).not.toHaveProperty("checkedKeyHashes");
        expect(JSON.stringify(second)).not.toMatch(
          /SYNTHETIC|example.invalid|synthetic-provider-instance/,
        );
        const collision = fixture();
        collision.licenses[0].key = "SYNTHETIC-Changed-Key";
        const rejected = await service.import(collision, "apply", true);
        expect(rejected.ok).toBe(false);
        expect(rejected.conflicts).toEqual([
          { code: "key_collision", recordId: "501" },
        ]);
        expect(rejected.inserted.licenses).toBe(0);
        await expect(service.import(fixture(), "apply", false)).rejects.toThrow(
          "legacy_mode_mismatch",
        );
      } finally {
        await context.close();
      }
    });
  },
);
