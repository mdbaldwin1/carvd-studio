import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import {
  integrationContext,
  manifest,
} from "../../test/integration/database-helper";
import { licenseKeyHmac } from "../security/license-key.service";
import { EntitlementsService } from "../entitlements/entitlements.service";

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "license repository transactions",
  () => {
    let context: Awaited<ReturnType<typeof integrationContext>>;
    beforeAll(async () => {
      context = await integrationContext();
    });
    beforeEach(async () => {
      await context.reset();
      await context.commerce.applyLegacyManifest(manifest(), "apply");
    });
    afterAll(async () => {
      await context?.close();
    });
    const keyHmac = licenseKeyHmac("Test-Key", "synthetic-key-pepper");
    const activation = (deviceIdHash: string) => ({
      keyHmac,
      deviceIdHash,
      deviceName: "Synthetic Device",
      at: new Date("2026-11-16T00:00:00Z"),
    });
    it("records a supplied legacy instance when it was not present in the export", async () => {
      const created = await context.licenses.activateInstallation({
        ...activation("a".repeat(64)),
        legacyInstanceId: "export-missing-instance",
      });
      expect(
        (
          await context.db.execute(
            sql`select legacy_instance_id from activations where id = ${created.activationId}`,
          )
        ).rows[0]?.legacy_instance_id,
      ).toBe("export-missing-instance");
    });

    it("returns one activation for retries and frees a slot after idempotent deactivation", async () => {
      const first = await context.licenses.activateInstallation(
        activation("a".repeat(64)),
      );
      expect(
        await context.licenses.activateInstallation(activation("a".repeat(64))),
      ).toEqual(first);
      expect(
        await context.licenses.deactivateInstallation(
          activation("a".repeat(64)),
        ),
      ).toBe(true);
      expect(
        await context.licenses.deactivateInstallation(
          activation("a".repeat(64)),
        ),
      ).toBe(true);
      expect(
        await context.licenses.deactivateInstallation(
          activation("b".repeat(64)),
        ),
      ).toBe(false);
      expect(
        (
          await context.licenses.activateInstallation(
            activation("b".repeat(64)),
          )
        ).activationId,
      ).not.toBe(first.activationId);
    });
    it("releases an imported legacy slot idempotently without allocating or spending replacement allowance", async () => {
      const source = manifest();
      source.instances.push({
        id: "legacy-release",
        licenseId: "license-1",
        deviceName: "Offline Device",
        activatedAt: "2026-01-01T00:00:00Z",
        deactivatedAt: null,
      });
      await context.commerce.applyLegacyManifest(source, "apply");
      await context.db.execute(sql`update licenses set status = 'disabled'`);
      const release = {
        ...activation("f".repeat(64)),
        legacyInstanceId: "legacy-release",
      };

      expect(await context.licenses.deactivateInstallation(release)).toBe(true);
      expect(await context.licenses.deactivateInstallation(release)).toBe(true);
      expect(
        await context.db.execute(
          sql`select deactivated_at is not null as released from activations where legacy_instance_id = 'legacy-release'`,
        ),
      ).toMatchObject({ rows: [{ released: true }], rowCount: 1 });
      expect(
        await context.db.execute(
          sql`select migration_replacement_used_at from licenses`,
        ),
      ).toMatchObject({
        rows: [{ migration_replacement_used_at: null }],
        rowCount: 1,
      });
    });
    it("keeps retry targeting stable when device and legacy evidence name different active rows", async () => {
      const source = manifest();
      source.licenses[0]!.activationLimit = 2;
      source.instances.push({
        id: "legacy-collision",
        licenseId: "license-1",
        deviceName: "Legacy Device",
        activatedAt: "2026-01-01T00:00:00Z",
        deactivatedAt: null,
      });
      await context.commerce.applyLegacyManifest(source, "apply");
      await context.licenses.activateInstallation(activation("f".repeat(64)));
      const release = {
        ...activation("f".repeat(64)),
        legacyInstanceId: "legacy-collision",
      };

      expect(await context.licenses.deactivateInstallation(release)).toBe(true);
      expect(await context.licenses.deactivateInstallation(release)).toBe(true);
      expect(
        await context.db.execute(
          sql`select legacy_instance_id from activations where deactivated_at is null`,
        ),
      ).toMatchObject({
        rows: [{ legacy_instance_id: "legacy-collision" }],
        rowCount: 1,
      });
    });
    it("permits exactly one simultaneous final-slot activation", async () => {
      const results = await Promise.allSettled([
        context.licenses.activateInstallation(activation("a".repeat(64))),
        context.licenses.activateInstallation(activation("b".repeat(64))),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.find((r) => r.status === "rejected")).toMatchObject({
        reason: { code: "activation_limit_reached" },
      });
    });
    it.each(["disabled", "revoked"] as const)(
      "retains %s status for validation and blocks activation",
      async (status) => {
        await context.db.execute(sql`update licenses set status = ${status}`);
        expect(
          await context.licenses.findLicenseForValidation(keyHmac),
        ).toMatchObject({ status });
        await expect(
          context.licenses.activateInstallation(activation("a".repeat(64))),
        ).rejects.toMatchObject({ code: `license_${status}` });
      },
    );
    it("enforces revoked and date-bounded entitlements within the activation transaction", async () => {
      const license = await context.licenses.findLicenseForValidation(keyHmac);
      const service = new EntitlementsService(context.licenses);
      const at = activation("a".repeat(64)).at;
      await context.db.transaction(async (first) => {
        expect((await first.execute(sql`show timezone`)).rows).toEqual([
          { TimeZone: "UTC" },
        ]);
        // Holding the first connection forces a second pooled session.
        await context.db.transaction(async (second) => {
          expect((await second.execute(sql`show timezone`)).rows).toEqual([
            { TimeZone: "UTC" },
          ]);
        });
      });
      expect(
        await service.hasActiveEntitlement(
          license!.customerId,
          "desktop_v1",
          at,
        ),
      ).toBe(true);
      await context.db.execute(
        sql`update entitlements set ends_at = '2026-01-02T00:00:00Z'`,
      );
      expect(
        await service.hasActiveEntitlement(
          license!.customerId,
          "desktop_v1",
          at,
        ),
      ).toBe(false);
      await expect(
        context.licenses.activateInstallation(activation("a".repeat(64))),
      ).rejects.toMatchObject({ code: "entitlement_inactive" });
    });
    it("matches a legacy instance without consuming another slot", async () => {
      const source = manifest();
      source.instances.push({
        id: "legacy-1",
        licenseId: "license-1",
        deviceName: "Old Device",
        activatedAt: "2026-01-01T00:00:00Z",
        deactivatedAt: null,
      });
      await context.commerce.applyLegacyManifest(source, "apply");
      const migrated = await context.licenses.activateInstallation({
        ...activation("a".repeat(64)),
        legacyInstanceId: "legacy-1",
      });
      expect(migrated.migrationReplacement).toBe(false);
      expect(
        await context.db.execute(
          sql`select id from activations where deactivated_at is null`,
        ),
      ).toMatchObject({ rowCount: 1 });
    });
    it("grants one recorded replacement at the imported limit and never grants it again", async () => {
      const source = manifest();
      source.instances.push({
        id: "legacy-1",
        licenseId: "license-1",
        deviceName: "Old Device",
        activatedAt: "2026-01-01T00:00:00Z",
        deactivatedAt: null,
      });
      await context.commerce.applyLegacyManifest(source, "apply");
      const first = await context.licenses.activateInstallation({
        ...activation("a".repeat(64)),
        legacyInstanceId: "unmatched",
      });
      expect(first.migrationReplacement).toBe(true);
      await context.licenses.deactivateInstallation(activation("a".repeat(64)));
      await expect(
        context.licenses.activateInstallation({
          ...activation("b".repeat(64)),
          legacyInstanceId: "unmatched",
        }),
      ).rejects.toMatchObject({ code: "activation_limit_reached" });
      expect(
        await context.db.execute(
          sql`select id from licenses where migration_replacement_used_at is not null`,
        ),
      ).toMatchObject({ rowCount: 1 });
    });
    it("does not give a replacement without migration evidence", async () => {
      const source = manifest();
      source.instances.push({
        id: "legacy-1",
        licenseId: "license-1",
        deviceName: "Old Device",
        activatedAt: "2026-01-01T00:00:00Z",
        deactivatedAt: null,
      });
      await context.commerce.applyLegacyManifest(source, "apply");
      await expect(
        context.licenses.activateInstallation(activation("a".repeat(64))),
      ).rejects.toMatchObject({ code: "activation_limit_reached" });
    });
  },
);
