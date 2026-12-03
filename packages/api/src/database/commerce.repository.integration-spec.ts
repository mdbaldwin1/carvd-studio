import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import {
  integrationContext,
  manifest,
} from "../../test/integration/database-helper";
import { licenseKeyHmac } from "../security/license-key.service";
import { activations } from "./schema";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import { invalidLegacyInputs } from "../../test/fixtures/invalid-legacy-inputs";
import type { LegacyLicenseManifest } from "./contracts";

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "commerce reconciliation",
  () => {
    let context: Awaited<ReturnType<typeof integrationContext>>;
    beforeAll(async () => {
      context = await integrationContext();
    });
    beforeEach(async () => {
      await context.reset();
    });
    afterAll(async () => {
      await context?.close();
    });
    it("persists no short license key or address-bearing commerce display name during import or replay", async () => {
      const source = manifest("XY");
      source.customers[0]!.displayName = "Customer <buyer@example.invalid>";
      for (const mode of ["apply", "apply"] as const) {
        expect(
          (await context.commerce.applyLegacyManifest(source, mode)).ok,
        ).toBe(true);
        expect(
          (await context.db.execute(sql`select key_last_four from licenses`))
            .rows,
        ).toEqual([{ key_last_four: "" }]);
        expect(
          (await context.db.execute(sql`select display_name from customers`))
            .rows,
        ).toEqual([{ display_name: "" }]);
      }
    });
    it("backfills matching recovery rows even when provider timestamps are stale, while preserving newer customer data", async () => {
      const source = manifest();
      source.licenses[0]!.sourceUpdatedAt = "2026-01-01T00:00:00Z";
      await context.commerce.applyLegacyManifest(source, "apply");
      await context.db.execute(sql`delete from customer_secrets`);
      await context.db.execute(sql`delete from license_secrets`);
      source.customers[0]!.displayName = "Stale name";
      const before = await context.commerce.applyLegacyManifest(
        source,
        "dry-run",
      );
      expect(before.recovery).toMatchObject({
        missingCustomerEmails: 1,
        missingLicenseKeys: 1,
      });
      const after = await context.commerce.applyLegacyManifest(source, "apply");
      expect(after.recovery).toEqual({
        missingCustomerEmails: 0,
        missingLicenseKeys: 0,
        mismatchedCustomerEmails: 0,
        mismatchedLicenseKeys: 0,
      });
      expect(
        (await context.db.execute(sql`select display_name from customers`))
          .rows[0]?.display_name,
      ).toBe("Test Buyer");
    });
    it.each(invalidLegacyInputs)(
      "rejects $name equally in dry-run and apply with no partial writes",
      async ({ mutate, code }) => {
        const source = JSON.parse(
          readFileSync(
            resolve(__dirname, "../../test/fixtures/legacy-manifest.v1.json"),
            "utf8",
          ),
        ) as LegacyLicenseManifest;
        mutate(source);
        // Capture only SQLSTATE, never the driver's sensitive query/parameters.
        const execute = async (mode: "dry-run" | "apply") =>
          context.commerce
            .applyLegacyManifest(source, mode)
            .catch((error: unknown) => {
              const failure = error as {
                code?: string;
                cause?: { code?: string };
              };
              return {
                ok: false,
                databaseError:
                  failure.cause?.code ?? failure.code ?? "unexpected_error",
              };
            });
        const dry = await execute("dry-run");
        const applied = await execute("apply");
        expect(
          (
            await context.db.execute(
              sql`select (select count(*) from customers)::int as customers, (select count(*) from purchases)::int as purchases, (select count(*) from licenses)::int as licenses, (select count(*) from activations)::int as activations`,
            )
          ).rows,
        ).toEqual([
          { customers: 0, purchases: 0, licenses: 0, activations: 0 },
        ]);
        expect({
          dryOk: dry.ok,
          applyDatabaseError:
            "databaseError" in applied ? applied.databaseError : null,
        }).toEqual({ dryOk: false, applyDatabaseError: null });
        expect(
          "conflicts" in applied
            ? applied.conflicts.map((conflict) => conflict.code)
            : [],
        ).toContain(code);
        expect(
          /SYNTHETIC|example.invalid|synthetic-provider-instance/.test(
            JSON.stringify([dry, applied]),
          ),
        ).toBe(false);
      },
    );
    it("does not lock an unrelated license while reconciling a scoped manifest", async () => {
      const first = manifest("First-Key");
      const second = manifest("Second-Key");
      second.customers[0]!.id = "customer-2";
      second.customers[0]!.email = "second@example.invalid";
      second.orders[0]!.id = "order-2";
      second.orders[0]!.customerId = "customer-2";
      second.licenses[0]!.id = "license-2";
      second.licenses[0]!.orderId = "order-2";
      await context.commerce.applyLegacyManifest(first, "apply");
      await context.commerce.applyLegacyManifest(second, "apply");
      second.customers[0]!.displayName = "Updated Second Buyer";

      let unlock!: () => void;
      let locked!: () => void;
      const release = new Promise<void>((resolve) => {
        unlock = resolve;
      });
      const acquired = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const holder = context.db.transaction(async (tx) => {
        await tx.execute(
          sql`select id from licenses where source_license_id = 'license-1' for update`,
        );
        locked();
        await release;
      });
      await acquired;
      const reconciliation = context.commerce.applyLegacyManifest(
        second,
        "apply",
      );
      let blockedTimer!: ReturnType<typeof setTimeout>;
      const outcome = await Promise.race([
        reconciliation.then(() => "completed" as const),
        new Promise<"blocked">((resolve) => {
          blockedTimer = setTimeout(() => resolve("blocked"), 2_000);
        }),
      ]);
      clearTimeout(blockedTimer);
      unlock();
      await holder;
      await reconciliation;
      expect(outcome).toBe("completed");
    });
    it("reports a provider instance already associated with another scoped license", async () => {
      const first = manifest("First-Key");
      first.instances.push({
        id: "shared-instance",
        licenseId: "license-1",
        deviceName: "First Device",
        activatedAt: "2026-01-01T00:00:00Z",
        deactivatedAt: null,
      });
      await context.commerce.applyLegacyManifest(first, "apply");
      const second = manifest("Second-Key");
      second.customers[0]!.id = "customer-2";
      second.orders[0]!.id = "order-2";
      second.orders[0]!.customerId = "customer-2";
      second.licenses[0]!.id = "license-2";
      second.licenses[0]!.orderId = "order-2";
      second.instances.push({
        id: "shared-instance",
        licenseId: "license-2",
        deviceName: "Second Device",
        activatedAt: "2026-01-02T00:00:00Z",
        deactivatedAt: null,
      });

      for (const mode of ["dry-run", "apply"] as const)
        expect(
          await context.commerce.applyLegacyManifest(second, mode),
        ).toMatchObject({
          ok: false,
          conflicts: [
            { code: "association_conflict", recordId: "shared-instance" },
          ],
        });
    });
    it("does not let an intended-license instance hide the same legacy id on another license", async () => {
      const first = manifest("First-Key");
      first.instances.push({
        id: "duplicated-legacy-instance",
        licenseId: "license-1",
        deviceName: "First Device",
        activatedAt: "2026-01-01T00:00:00Z",
        deactivatedAt: null,
      });
      await context.commerce.applyLegacyManifest(first, "apply");
      const second = manifest("Second-Key");
      second.customers[0]!.id = "customer-2";
      second.orders[0]!.id = "order-2";
      second.orders[0]!.customerId = "customer-2";
      second.licenses[0]!.id = "license-2";
      second.licenses[0]!.orderId = "order-2";
      await context.commerce.applyLegacyManifest(second, "apply");
      await context.db.execute(sql`
        insert into activations (id, license_id, device_id_hash, device_name, legacy_instance_id, carvd_activated_at)
        select '55555555-5555-4555-8555-555555555555', id, ${"b".repeat(64)}, 'Second Device', 'duplicated-legacy-instance', now()
        from licenses where source = 'lemonsqueezy' and source_license_id = 'license-2'
      `);

      expect(
        await context.commerce.applyLegacyManifest(first, "dry-run"),
      ).toMatchObject({
        ok: false,
        conflicts: [
          {
            code: "association_conflict",
            recordId: "duplicated-legacy-instance",
          },
        ],
      });
    });
    it("revokes siblings through persisted non-derived purchase and grant identities", async () => {
      const seed = manifest();
      await context.commerce.applyLegacyManifest(seed, "apply");
      await context.db.execute(sql`
        insert into purchases (id, customer_id, plan_id, provider, provider_order_id, status, purchased_at)
        select '11111111-1111-4111-8111-111111111111', customer_id, plan_id, 'lemonsqueezy', 'natural-order', 'paid', purchased_at from purchases limit 1
      `);
      await context.db.execute(sql`
        insert into entitlements (id, customer_id, code, source_type, source_id, status, starts_at)
        select '22222222-2222-4222-8222-222222222222', customer_id, 'desktop_v1', 'purchase', '11111111-1111-4111-8111-111111111111', 'active', purchased_at from purchases where id = '11111111-1111-4111-8111-111111111111'
      `);
      await context.db.execute(sql`
        insert into licenses (id, customer_id, entitlement_id, key_hmac, key_last_four, activation_limit, status, source, source_license_id)
        select '33333333-3333-4333-8333-333333333333', customer_id, '22222222-2222-4222-8222-222222222222', ${licenseKeyHmac("Natural-Key-1", "synthetic-key-pepper")}, 'ey-1', 1, 'active', 'lemonsqueezy', 'natural-license-1' from purchases where id = '11111111-1111-4111-8111-111111111111'
      `);
      await context.db.execute(sql`
        insert into licenses (id, customer_id, entitlement_id, key_hmac, key_last_four, activation_limit, status, source, source_license_id)
        select '44444444-4444-4444-8444-444444444444', customer_id, '22222222-2222-4222-8222-222222222222', ${licenseKeyHmac("Natural-Key-2", "synthetic-key-pepper")}, 'ey-2', 1, 'active', 'lemonsqueezy', 'natural-license-2' from purchases where id = '11111111-1111-4111-8111-111111111111'
      `);
      const update = manifest("Natural-Key-1");
      update.orders[0]!.id = "natural-order";
      update.orders[0]!.status = "refunded";
      update.orders[0]!.refundedAt = "2026-03-01T00:00:00Z";
      update.licenses[0]!.id = "natural-license-1";
      update.licenses[0]!.orderId = "natural-order";
      expect(
        await context.commerce.applyLegacyManifest(update, "apply"),
      ).toMatchObject({ ok: true });
      expect(
        await context.db.execute(
          sql`select source_license_id, status from licenses where source_license_id like 'natural-license-%' order by source_license_id`,
        ),
      ).toMatchObject({
        rows: [
          { source_license_id: "natural-license-1", status: "revoked" },
          { source_license_id: "natural-license-2", status: "revoked" },
        ],
      });
    });
    it("rejects year zero in the direct complete-export boundary", async () => {
      const source = manifest();
      source.instanceSnapshot = {
        source: "provider-export",
        capturedAt: "0000-01-01T00:00:00Z",
        completeLicenseIds: ["license-1"],
      };
      for (const mode of ["dry-run", "apply"] as const) {
        const report = await context.commerce
          .applyLegacyManifest(source, mode)
          .catch(() => ({ ok: false, unexpectedDatabaseError: true }));
        expect(report).toMatchObject({
          ok: false,
          conflicts: [{ code: "invalid_date", recordId: "snapshot" }],
        });
      }
    });
    it.each(["0001-01-01T00:00:00Z", "9999-12-31T23:59:59Z"])(
      "persists supported UTC boundary %s and Unicode without changing key identity",
      async (at) => {
        const source = manifest("MiXeD-é水");
        source.customers[0]!.displayName = "Élise 水 🪵";
        source.orders[0]!.purchasedAt = at;
        source.licenses[0]!.createdAt = at;
        const dry = await context.commerce.applyLegacyManifest(
          source,
          "dry-run",
        );
        const applied = await context.commerce.applyLegacyManifest(
          source,
          "apply",
        );
        expect(applied).toEqual({ ...dry, mode: "apply" });
        expect(applied.ok).toBe(true);
        const stored = await context.db.execute(
          sql`select c.display_name, l.key_last_four, extract(year from l.created_at)::int as year from customers c join licenses l on l.customer_id = c.id`,
        );
        expect(stored.rows).toEqual([
          {
            display_name: "Élise 水 🪵",
            key_last_four: "D-é水",
            year: Number(at.slice(0, 4)),
          },
        ]);
      },
    );
    it.each([false, true])(
      "inserts customer dependencies beside a stale license when the new order has a fresh license: %s",
      async (withFreshLicense) => {
        const source = manifest();
        source.licenses[0]!.sourceUpdatedAt = "2026-02-01T00:00:00Z";
        await context.commerce.applyLegacyManifest(source, "apply");
        const originalCustomer = await context.db.execute(
          sql`select display_name, email_hash from customers`,
        );
        source.customers[0]!.displayName = "Stale customer overwrite";
        source.customers[0]!.email = "stale@example.invalid";
        source.customers.push({
          id: "customer-2",
          email: "second@example.invalid",
          displayName: "Second Buyer",
        });
        source.orders.push({
          ...source.orders[0]!,
          id: "order-2",
          customerId: "customer-2",
        });
        if (withFreshLicense)
          source.licenses.push({
            ...source.licenses[0]!,
            id: "license-2",
            orderId: "order-2",
            key: "Second-Key",
          });
        const dryRun = await context.commerce.applyLegacyManifest(
          source,
          "dry-run",
        );
        expect(dryRun).toMatchObject({
          ok: true,
          inserted: {
            customers: 1,
            purchases: 1,
            entitlements: 1,
            licenses: withFreshLicense ? 1 : 0,
          },
          updated: { customers: 0 },
          skipped: { customers: 1, licenses: 1 },
        });
        expect(
          (
            await context.db.execute(
              sql`select count(*)::int as count from customers`,
            )
          ).rows,
        ).toEqual([{ count: 1 }]);
        const apply = await context.commerce.applyLegacyManifest(
          source,
          "apply",
        );
        expect(apply).toEqual({ ...dryRun, mode: "apply" });
        expect(
          (
            await context.db.execute(
              sql`select display_name, email_hash from customers where display_name = 'Test Buyer'`,
            )
          ).rows,
        ).toEqual(originalCustomer.rows);
        expect(
          (
            await context.db.execute(
              sql`select count(*)::int as count from purchases p left join customers c on c.id = p.customer_id where c.id is null`,
            )
          ).rows,
        ).toEqual([{ count: 0 }]);
        expect(
          (
            await context.db.execute(
              sql`select count(*)::int as count from entitlements e left join customers c on c.id = e.customer_id left join purchases p on p.id = e.source_id where c.id is null or p.id is null`,
            )
          ).rows,
        ).toEqual([{ count: 0 }]);
        expect(
          (
            await context.db.execute(
              sql`select count(*)::int as count from customers`,
            )
          ).rows,
        ).toEqual([{ count: 2 }]);
        expect(
          (
            await context.db.execute(
              sql`select count(*)::int as count from purchases`,
            )
          ).rows,
        ).toEqual([{ count: 2 }]);
        expect(
          (
            await context.db.execute(
              sql`select count(*)::int as count from entitlements`,
            )
          ).rows,
        ).toEqual([{ count: 2 }]);
        const replay = await context.commerce.applyLegacyManifest(
          source,
          "apply",
        );
        expect(replay).toMatchObject({
          ok: true,
          inserted: {
            customers: 0,
            purchases: 0,
            entitlements: 0,
            licenses: 0,
            activations: 0,
          },
          updated: {
            customers: 0,
            purchases: 0,
            entitlements: 0,
            licenses: 0,
            activations: 0,
          },
          skipped: { customers: 2, purchases: 2, entitlements: 2 },
        });
      },
    );
    it("imports complete instances at an unchanged license version after a partial bridge snapshot", async () => {
      const source = manifest();
      source.licenses[0]!.sourceUpdatedAt = "2026-02-01T00:00:00Z";
      await context.commerce.applyLegacyManifest(source, "apply");
      source.instances.push({
        id: "late-instance",
        licenseId: "license-1",
        deviceName: "Provider device",
        activatedAt: "2026-01-01T00:00:00Z",
        deactivatedAt: null,
      });
      source.instanceSnapshot = {
        source: "provider-export",
        capturedAt: "2026-03-01T00:00:00Z",
        completeLicenseIds: ["license-1"],
      };
      expect(
        await context.commerce.applyLegacyManifest(source, "apply"),
      ).toMatchObject({
        ok: true,
        inserted: { activations: 1 },
        skipped: { licenses: 1 },
      });
      expect(
        (
          await context.db.execute(
            sql`select count(*)::int as count from activations where deactivated_at is null`,
          )
        ).rows,
      ).toEqual([{ count: 1 }]);
      expect(
        await context.commerce.applyLegacyManifest(source, "apply"),
      ).toMatchObject({
        inserted: { activations: 0 },
        updated: { activations: 0 },
      });
    });
    it("reconciles a newly fully refunded order independently of an unchanged license version", async () => {
      const source = manifest();
      source.licenses[0]!.sourceUpdatedAt = "2026-02-01T00:00:00Z";
      await context.commerce.applyLegacyManifest(source, "apply");
      source.orders[0]!.status = "refunded";
      source.orders[0]!.refundedAt = "2026-03-01T00:00:00Z";
      expect(
        await context.commerce.applyLegacyManifest(source, "dry-run"),
      ).toMatchObject({
        updated: { purchases: 1, entitlements: 1, licenses: 1 },
      });
      await context.commerce.applyLegacyManifest(source, "apply");
      expect(
        (await context.db.execute(sql`select status from licenses`)).rows,
      ).toEqual([{ status: "revoked" }]);
      expect(
        (await context.db.execute(sql`select status from entitlements`)).rows,
      ).toEqual([{ status: "revoked" }]);
      source.orders[0]!.status = "paid";
      source.orders[0]!.refundedAt = null;
      await context.commerce.applyLegacyManifest(source, "apply");
      expect(
        (await context.db.execute(sql`select status from purchases`)).rows,
      ).toEqual([{ status: "refunded" }]);
    });
    it("counts a late-arriving instance by license and legacy identity after Carvd has migrated it", async () => {
      const source = manifest();
      await context.commerce.applyLegacyManifest(source, "apply");
      await context.licenses.activateInstallation({
        keyHmac: licenseKeyHmac("Test-Key", "synthetic-key-pepper"),
        deviceIdHash: "a".repeat(64),
        deviceName: "Carvd migrated device",
        legacyInstanceId: "late-instance",
        at: new Date("2026-02-01T00:00:00Z"),
      });
      source.instances.push({
        id: "late-instance",
        licenseId: "license-1",
        deviceName: "Provider device",
        activatedAt: "2026-01-01T00:00:00Z",
        deactivatedAt: null,
      });
      for (const mode of ["dry-run", "apply", "apply"] as const)
        expect(
          await context.commerce.applyLegacyManifest(source, mode),
        ).toMatchObject({
          ok: true,
          inserted: { activations: 0 },
          skipped: { activations: 1 },
        });
      expect(
        (
          await context.db.execute(
            sql`select device_name, count(*)::int as count from activations group by device_name`,
          )
        ).rows,
      ).toEqual([{ device_name: "Carvd migrated device", count: 1 }]);
    });
    it("removes only missing provider instances in a complete scope, preserves Carvd history, and releases slots", async () => {
      const source = manifest();
      source.licenses[0]!.activationLimit = 3;
      source.licenses.push({
        ...source.licenses[0]!,
        id: "license-2",
        key: "Second-Key",
      });
      for (const [id, licenseId] of [
        ["removed", "license-1"],
        ["migrated", "license-1"],
        ["other-scope", "license-2"],
      ])
        source.instances.push({
          id: id!,
          licenseId: licenseId!,
          deviceName: "Provider device",
          activatedAt: "2026-01-01T00:00:00Z",
          deactivatedAt: null,
        });
      await context.commerce.applyLegacyManifest(source, "apply");
      const activate = (deviceIdHash: string, legacyInstanceId?: string) =>
        context.licenses.activateInstallation({
          keyHmac: licenseKeyHmac("Test-Key", "synthetic-key-pepper"),
          deviceIdHash,
          deviceName: "Carvd device",
          legacyInstanceId,
          at: new Date("2026-02-01T00:00:00Z"),
        });
      await activate("a".repeat(64), "migrated");
      await activate("b".repeat(64));
      const complete = globalThis.structuredClone(source);
      complete.instances = [];
      complete.instanceSnapshot = {
        source: "provider-export",
        capturedAt: "2026-03-01T00:00:00Z",
        completeLicenseIds: ["license-1"],
      };
      // An omitted scope remains partial and cannot release occupied slots.
      await context.commerce.applyLegacyManifest(
        { ...complete, instanceSnapshot: undefined },
        "apply",
      );
      await expect(activate("c".repeat(64))).rejects.toMatchObject({
        code: "activation_limit_reached",
      });
      expect(
        await context.commerce.applyLegacyManifest(complete, "dry-run"),
      ).toMatchObject({ updated: { activations: 1 } });
      await context.commerce.applyLegacyManifest(complete, "apply");
      await expect(activate("c".repeat(64))).resolves.toMatchObject({
        entitlements: ["desktop_v1"],
      });
      expect(
        (
          await context.db.execute(
            sql`select legacy_instance_id, deactivated_at is null as active from activations where legacy_instance_id is not null order by legacy_instance_id`,
          )
        ).rows,
      ).toEqual([
        { legacy_instance_id: "migrated", active: true },
        { legacy_instance_id: "other-scope", active: true },
        { legacy_instance_id: "removed", active: false },
      ]);
      source.instanceSnapshot = {
        source: "provider-export",
        capturedAt: "2026-02-28T00:00:00Z",
        completeLicenseIds: ["license-1"],
      };
      await context.commerce.applyLegacyManifest(source, "apply");
      expect(
        (
          await context.db.execute(
            sql`select deactivated_at is null as active from activations where legacy_instance_id = 'removed'`,
          )
        ).rows,
      ).toEqual([{ active: false }]);
      expect(
        await context.commerce.applyLegacyManifest(complete, "apply"),
      ).toMatchObject({
        inserted: { activations: 0 },
        updated: { activations: 0 },
      });
    });
    it("rejects oversized activation limits at the direct repository dry-run boundary", async () => {
      const source = manifest();
      source.licenses[0]!.activationLimit = 2147483648;
      expect(
        await context.commerce.applyLegacyManifest(source, "dry-run"),
      ).toMatchObject({
        ok: false,
        conflicts: [{ code: "invalid_manifest", recordId: "license-1" }],
      });
    });
    it("rejects complete-instance claims at the webhook boundary without committing an event marker", async () => {
      const source = manifest();
      source.instanceSnapshot = {
        source: "provider-export",
        capturedAt: "2026-03-01T00:00:00Z",
        completeLicenseIds: ["license-1"],
      };
      await expect(
        context.commerce.applyProviderEvent({
          provider: "lemonsqueezy",
          eventFingerprint: "invalid-complete-webhook",
          eventType: "license_key_updated",
          resourceId: "license-1",
          payloadSha256: "a".repeat(64),
          receivedAt: new Date(),
          mutation: { type: "upsert", manifest: source },
        }),
      ).rejects.toThrow("webhook_snapshot_must_be_partial");
      expect(
        (
          await context.db.execute(
            sql`select count(*)::int as count from provider_events`,
          )
        ).rows,
      ).toEqual([{ count: 0 }]);
    });
    it("does not let an unversioned partial snapshot resurrect an instance deleted by a complete export", async () => {
      const source = manifest();
      source.instances.push({
        id: "removed",
        licenseId: "license-1",
        deviceName: "Provider",
        activatedAt: "2026-01-01T00:00:00Z",
        deactivatedAt: null,
      });
      await context.commerce.applyLegacyManifest(source, "apply");
      await context.commerce.applyLegacyManifest(
        {
          ...source,
          instances: [],
          instanceSnapshot: {
            source: "provider-export",
            capturedAt: "2026-03-01T00:00:00Z",
            completeLicenseIds: ["license-1"],
          },
        },
        "apply",
      );
      await context.commerce.applyLegacyManifest(source, "apply");
      expect(
        (
          await context.db.execute(
            sql`select deactivated_at is null as active from activations`,
          )
        ).rows,
      ).toEqual([{ active: false }]);
    });
    it("revokes every sibling when an independently refunded order snapshot includes only one license", async () => {
      const source = manifest();
      source.licenses[0]!.sourceUpdatedAt = "2026-02-01T00:00:00Z";
      source.licenses.push({
        ...source.licenses[0]!,
        id: "license-2",
        key: "Second-Key",
      });
      await context.commerce.applyLegacyManifest(source, "apply");
      source.licenses.pop();
      source.orders[0]!.status = "refunded";
      source.orders[0]!.refundedAt = "2026-03-01T00:00:00Z";
      expect(
        await context.commerce.applyLegacyManifest(source, "dry-run"),
      ).toMatchObject({ updated: { licenses: 2 } });
      await context.commerce.applyLegacyManifest(source, "apply");
      expect(
        (await context.db.execute(sql`select status from licenses`)).rows,
      ).toEqual([{ status: "revoked" }, { status: "revoked" }]);
    });
    it.each(["new", "updated"])(
      "reconciles a %s sibling when another license on the order is unchanged",
      async (kind) => {
        const source = manifest();
        source.licenses[0]!.sourceUpdatedAt = "2026-01-01T00:00:00Z";
        const sibling = {
          ...source.licenses[0]!,
          id: "license-2",
          key: "Second-Key",
        };
        if (kind === "updated") source.licenses.push(sibling);
        await context.commerce.applyLegacyManifest(source, "apply");
        if (kind === "new") source.licenses.push(sibling);
        Object.assign(source.licenses[1]!, {
          sourceUpdatedAt: "2026-02-01T00:00:00Z",
          status: kind === "updated" ? "disabled" : "active",
        });
        const report = await context.commerce.applyLegacyManifest(
          source,
          "apply",
        );
        expect(report).toMatchObject({
          ok: true,
          skipped: { licenses: 1 },
          [kind === "new" ? "inserted" : "updated"]: { licenses: 1 },
        });
        expect(
          (
            await context.db.execute(
              sql`select source_license_id, status from licenses order by source_license_id`,
            )
          ).rows,
        ).toEqual([
          { source_license_id: "license-1", status: "active" },
          {
            source_license_id: "license-2",
            status: kind === "updated" ? "disabled" : "active",
          },
        ]);
        expect(
          (await context.db.execute(sql`select status from purchases`)).rows,
        ).toEqual([{ status: "paid" }]);
        expect(
          (await context.db.execute(sql`select status from entitlements`)).rows,
        ).toEqual([{ status: "active" }]);
      },
    );
    it("keeps a full refund terminal while adding a fresh sibling from a paid snapshot", async () => {
      const source = manifest();
      source.licenses[0]!.sourceUpdatedAt = "2026-01-01T00:00:00Z";
      await context.commerce.applyLegacyManifest(source, "apply");
      await context.commerce.applyProviderEvent({
        provider: "lemonsqueezy",
        eventFingerprint: "terminal-refund",
        eventType: "order_refunded",
        resourceId: "order-1",
        payloadSha256: "a".repeat(64),
        receivedAt: new Date(),
        mutation: {
          type: "refund",
          providerOrderId: "order-1",
          at: new Date("2026-03-01T00:00:00Z"),
        },
      });
      source.licenses.push({
        ...source.licenses[0]!,
        id: "license-2",
        key: "Second-Key",
        sourceUpdatedAt: "2026-02-01T00:00:00Z",
      });
      await context.commerce.applyLegacyManifest(source, "apply");
      expect(
        (
          await context.db.execute(
            sql`select source_license_id, status from licenses order by source_license_id`,
          )
        ).rows,
      ).toEqual([
        { source_license_id: "license-1", status: "revoked" },
        { source_license_id: "license-2", status: "revoked" },
      ]);
      expect(
        (
          await context.db.execute(
            sql`select status, to_char(refunded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as refunded_at from purchases`,
          )
        ).rows,
      ).toEqual([{ status: "refunded", refunded_at: "2026-03-01T00:00:00Z" }]);
      expect(
        (await context.db.execute(sql`select status from entitlements`)).rows,
      ).toEqual([{ status: "revoked" }]);
      await expect(
        context.licenses.activateInstallation({
          keyHmac: licenseKeyHmac("Second-Key", "synthetic-key-pepper"),
          deviceIdHash: "c".repeat(64),
          deviceName: "Fresh Device",
          at: new Date(),
        }),
      ).rejects.toMatchObject({ code: "license_revoked" });
    });
    it("does not resurrect a fully refunded purchase from a newer paid license version", async () => {
      const source = manifest();
      source.licenses[0]!.sourceUpdatedAt = "2026-01-01T00:00:00Z";
      await context.commerce.applyLegacyManifest(source, "apply");
      const pending = globalThis.structuredClone(source);
      pending.licenses[0]!.sourceUpdatedAt = "2026-02-01T00:00:00Z";
      await context.commerce.applyProviderEvent({
        provider: "lemonsqueezy",
        eventFingerprint: "terminal-refund",
        eventType: "order_refunded",
        resourceId: "order-1",
        payloadSha256: "a".repeat(64),
        receivedAt: new Date(),
        mutation: {
          type: "refund",
          providerOrderId: "order-1",
          at: new Date("2026-03-01T00:00:00Z"),
        },
      });
      await context.commerce.applyLegacyManifest(pending, "apply");
      expect(
        (await context.db.execute(sql`select status from licenses`)).rows,
      ).toEqual([{ status: "revoked" }]);
      expect(
        (
          await context.db.execute(
            sql`select status, to_char(refunded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as refunded_at from purchases`,
          )
        ).rows,
      ).toEqual([{ status: "refunded", refunded_at: "2026-03-01T00:00:00Z" }]);
      expect(
        (await context.db.execute(sql`select status from entitlements`)).rows,
      ).toEqual([{ status: "revoked" }]);
    });
    it("does not re-grant restricted shared access when adding a fresh sibling", async () => {
      const source = manifest();
      source.licenses[0]!.sourceUpdatedAt = "2026-01-01T00:00:00Z";
      await context.commerce.applyLegacyManifest(source, "apply");
      await context.db.execute(
        sql`update entitlements set status = 'suspended', starts_at = '2026-02-01T00:00:00Z', ends_at = '2026-12-01T00:00:00Z'`,
      );
      const before = await context.db.execute(
        sql`select status, starts_at, ends_at from entitlements`,
      );
      source.licenses.push({
        ...source.licenses[0]!,
        id: "license-2",
        key: "Second-Key",
        sourceUpdatedAt: "2026-02-01T00:00:00Z",
      });
      await context.commerce.applyLegacyManifest(source, "apply");
      expect(
        (
          await context.db.execute(
            sql`select status, starts_at, ends_at from entitlements`,
          )
        ).rows,
      ).toEqual(before.rows);
      expect(
        (await context.db.execute(sql`select id from licenses`)).rowCount,
      ).toBe(2);
      await expect(
        context.licenses.activateInstallation({
          keyHmac: licenseKeyHmac("Second-Key", "synthetic-key-pepper"),
          deviceIdHash: "d".repeat(64),
          deviceName: "Fresh Device",
          at: new Date(),
        }),
      ).rejects.toMatchObject({ code: "entitlement_inactive" });
    });
    it("preserves stale license fields while independently accepting a terminal order refund and event marker", async () => {
      const newer = manifest();
      Object.assign(newer.licenses[0]!, {
        sourceUpdatedAt: "2026-02-01T00:00:00.000002Z",
        status: "disabled",
        activationLimit: 1,
      });
      await context.commerce.applyLegacyManifest(newer, "apply");
      const older = manifest();
      Object.assign(older.licenses[0]!, {
        sourceUpdatedAt: "2026-02-01T00:00:00.000001Z",
        activationLimit: 3,
      });
      older.customers[0]!.displayName = "Must Not Apply";
      older.orders[0]!.status = "refunded";
      older.orders[0]!.refundedAt = "2026-01-15T00:00:00Z";
      older.instances.push({
        id: "stale-instance",
        licenseId: "license-1",
        deviceName: "Must Not Apply",
        activatedAt: "2026-01-01T00:00:00Z",
        deactivatedAt: null,
      });
      expect(
        await context.commerce.applyProviderEvent({
          provider: "lemonsqueezy",
          eventFingerprint: "stale-event",
          eventType: "license_key_updated",
          resourceId: "license-1",
          payloadSha256: "a".repeat(64),
          receivedAt: new Date(),
          mutation: { type: "upsert", manifest: older },
        }),
      ).toEqual({ processed: true });
      expect(
        (
          await context.db.execute(
            sql`select status, activation_limit from licenses`,
          )
        ).rows,
      ).toEqual([{ status: "revoked", activation_limit: 1 }]);
      expect(
        (await context.db.execute(sql`select status from purchases`)).rows,
      ).toEqual([{ status: "refunded" }]);
      expect(
        (await context.db.execute(sql`select status from entitlements`)).rows,
      ).toEqual([{ status: "revoked" }]);
      expect(
        (await context.db.execute(sql`select display_name from customers`))
          .rows,
      ).toEqual([{ display_name: "Test Buyer" }]);
      expect(
        (await context.db.execute(sql`select id from activations`)).rowCount,
      ).toBe(0);
      expect(
        (
          await context.db.execute(
            sql`select id from provider_events where processed_at is not null`,
          )
        ).rowCount,
      ).toBe(1);
    });
    it.each(["equal", "older", "unversioned"])(
      "preserves a known provider version against a %s legacy snapshot",
      async (kind) => {
        const source = manifest();
        Object.assign(source.licenses[0]!, {
          sourceUpdatedAt: "2026-02-01T00:00:00.000002Z",
          status: "disabled",
        });
        await context.commerce.applyLegacyManifest(source, "apply");
        const replay = manifest();
        if (kind !== "unversioned")
          Object.assign(replay.licenses[0]!, {
            sourceUpdatedAt:
              kind === "equal"
                ? "2026-02-01T00:00:00.000002Z"
                : "2026-02-01T00:00:00.000001Z",
          });
        for (const mode of ["dry-run", "apply"] as const) {
          expect(
            await context.commerce.applyLegacyManifest(replay, mode),
          ).toMatchObject({
            ok: true,
            skipped: {
              customers: 1,
              purchases: 1,
              entitlements: 1,
              licenses: 1,
            },
            updated: { licenses: 0 },
          });
          expect(
            (await context.db.execute(sql`select status from licenses`)).rows,
          ).toEqual([{ status: "disabled" }]);
        }
      },
    );
    it("initializes missing provider versions and preserves PostgreSQL microsecond ordering", async () => {
      const source = manifest();
      await context.commerce.applyLegacyManifest(source, "apply");
      Object.assign(source.licenses[0]!, {
        sourceUpdatedAt: "2026-02-01T00:00:00.000001Z",
        status: "disabled",
      });
      await context.commerce.applyLegacyManifest(source, "apply");
      expect(
        (await context.db.execute(sql`select status from licenses`)).rows,
      ).toEqual([{ status: "disabled" }]);
      Object.assign(source.licenses[0]!, {
        sourceUpdatedAt: "2026-02-01T00:00:00.000002Z",
        status: "active",
      });
      expect(
        await context.commerce.applyLegacyManifest(source, "apply"),
      ).toMatchObject({ updated: { licenses: 1 } });
      expect(
        (
          await context.db.execute(
            sql`select status, to_char(source_updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as version from licenses`,
          )
        ).rows,
      ).toEqual([{ status: "active", version: "2026-02-01T00:00:00.000002Z" }]);
      expect(
        await context.commerce.applyLegacyManifest(source, "apply"),
      ).toMatchObject({ skipped: { licenses: 1 }, updated: { licenses: 0 } });
    });
    it("keeps full refunds authoritative when the license snapshot version is equal", async () => {
      const source = manifest();
      Object.assign(source.licenses[0]!, {
        sourceUpdatedAt: "2026-02-01T00:00:00Z",
      });
      await context.commerce.applyLegacyManifest(source, "apply");
      await context.commerce.applyProviderEvent({
        provider: "lemonsqueezy",
        eventFingerprint: "full-refund",
        eventType: "order_refunded",
        resourceId: "order-1",
        payloadSha256: "a".repeat(64),
        receivedAt: new Date(),
        mutation: {
          type: "refund",
          providerOrderId: "order-1",
          at: new Date("2026-03-01T00:00:00Z"),
        },
      });
      await context.commerce.applyLegacyManifest(source, "apply");
      expect(
        (await context.db.execute(sql`select status from licenses`)).rows,
      ).toEqual([{ status: "revoked" }]);
      expect(
        (await context.db.execute(sql`select status from purchases`)).rows,
      ).toEqual([{ status: "refunded" }]);
      expect(
        (await context.db.execute(sql`select status from entitlements`)).rows,
      ).toEqual([{ status: "revoked" }]);
    });
    it("leaves persisted timestamps unchanged when replay reports skipped records", async () => {
      await context.commerce.applyLegacyManifest(manifest(), "apply");
      await context.db.execute(
        sql`update customers set updated_at = '2026-01-01T00:00:00Z'`,
      );
      await context.db.execute(
        sql`update licenses set updated_at = '2026-01-01T00:00:00Z'`,
      );
      const report = await context.commerce.applyLegacyManifest(
        manifest(),
        "apply",
      );
      expect(report).toMatchObject({
        ok: true,
        skipped: { customers: 1, licenses: 1 },
      });
      expect(
        (
          await context.db.execute(
            sql`select extract(epoch from updated_at)::float8 as epoch from customers`,
          )
        ).rows[0]?.epoch,
      ).toBe(1767225600);
      expect(
        (
          await context.db.execute(
            sql`select extract(epoch from updated_at)::float8 as epoch from licenses`,
          )
        ).rows[0]?.epoch,
      ).toBe(1767225600);
    });
    it("imports once, replays without duplicate grants, and stores only hashes", async () => {
      expect(
        await context.commerce.applyLegacyManifest(manifest(), "apply"),
      ).toMatchObject({
        ok: true,
        inserted: { customers: 1, purchases: 1, entitlements: 1, licenses: 1 },
      });
      expect(
        await context.commerce.applyLegacyManifest(manifest(), "apply"),
      ).toMatchObject({
        ok: true,
        inserted: { customers: 0, purchases: 0, entitlements: 0, licenses: 0 },
      });
      const result = await context.db.execute(
        sql`select row_to_json(c) as customer from customers c`,
      );
      const stored = JSON.stringify(result.rows);
      expect(stored).not.toContain("example.invalid");
      expect(stored).not.toContain("Test-Key");
      expect(result.rows[0]?.customer).toMatchObject({
        email_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      expect(
        (
          await context.db.execute(
            sql`select count(*)::int as n from entitlements`,
          )
        ).rows[0]?.n,
      ).toBe(1);
    });
    it("dry-runs new records without writes and reconciles existing key conflicts", async () => {
      const source = manifest();
      expect(
        await context.commerce.applyLegacyManifest(source, "dry-run"),
      ).toMatchObject({ ok: true, inserted: { licenses: 1 } });
      expect(
        (
          await context.db.execute(
            sql`select count(*)::int as n from customers`,
          )
        ).rows[0]?.n,
      ).toBe(0);
      await context.commerce.applyLegacyManifest(source, "apply");
      source.licenses[0]!.id = "other-provider-license";
      for (const mode of ["dry-run", "apply"] as const) {
        expect(
          await context.commerce.applyLegacyManifest(source, mode),
        ).toMatchObject({
          ok: false,
          conflicts: [
            { code: "key_collision", recordId: "other-provider-license" },
          ],
        });
      }
      expect(
        (await context.db.execute(sql`select count(*)::int as n from licenses`))
          .rows[0]?.n,
      ).toBe(1);
    });
    it("keeps case-distinct keys separate and rolls back an entire trim-colliding manifest", async () => {
      const source = manifest("Case-Key");
      source.licenses.push({
        ...source.licenses[0]!,
        id: "license-2",
        key: "case-key",
      });
      expect(
        await context.commerce.applyLegacyManifest(source, "apply"),
      ).toMatchObject({ ok: true, inserted: { licenses: 2 } });
      expect(
        await context.licenses.findLicenseForValidation(
          licenseKeyHmac("case-key", "synthetic-key-pepper"),
        ),
      ).not.toBeNull();
      await context.reset();
      source.licenses[1]!.key = " Case-Key\t";
      const report = await context.commerce.applyLegacyManifest(
        source,
        "apply",
      );
      expect(report).toMatchObject({
        ok: false,
        conflicts: [{ code: "key_collision", recordId: "license-2" }],
      });
      expect(JSON.stringify(report)).not.toContain("Case-Key");
      expect(
        (
          await context.db.execute(
            sql`select count(*)::int as n from customers`,
          )
        ).rows[0]?.n,
      ).toBe(0);
    });
    it("rejects missing associations, invalid dates, duplicate ids and unknown mappings before writes", async () => {
      const sources = [manifest(), manifest(), manifest(), manifest()];
      sources[0]!.orders[0]!.customerId = "missing";
      sources[1]!.orders[0]!.purchasedAt = "not-a-date";
      sources[2]!.customers.push({ ...sources[2]!.customers[0]! });
      sources[3]!.mappings = [];
      for (const source of sources) {
        expect(
          await context.commerce.applyLegacyManifest(source, "apply"),
        ).toMatchObject({ ok: false });
      }
      expect(
        (
          await context.db.execute(
            sql`select count(*)::int as n from customers`,
          )
        ).rows[0]?.n,
      ).toBe(0);
    });
    it("reconciles provider-owned instance deactivation and frees the activation slot", async () => {
      const source = manifest();
      source.instances.push({
        id: "legacy-1",
        licenseId: "license-1",
        deviceName: "Old Device",
        activatedAt: "2026-01-01T00:00:00Z",
        deactivatedAt: null,
      });
      await context.commerce.applyLegacyManifest(source, "apply");
      source.instances[0]!.deviceName = "Updated Provider Device";
      source.instances[0]!.activatedAt = "2026-02-01T00:00:00Z";
      source.instances[0]!.deactivatedAt = "2026-03-01T00:00:00Z";
      expect(
        await context.commerce.applyLegacyManifest(source, "dry-run"),
      ).toMatchObject({
        ok: true,
        updated: { activations: 1 },
        skipped: { activations: 0 },
      });
      expect(
        (await context.db.select().from(activations))[0]?.deactivatedAt,
      ).toBeNull();
      expect(
        await context.commerce.applyLegacyManifest(source, "apply"),
      ).toMatchObject({
        ok: true,
        updated: { activations: 1 },
        skipped: { activations: 0 },
      });
      expect((await context.db.select().from(activations))[0]).toMatchObject({
        deviceName: "Updated Provider Device",
        activatedAt: new Date("2026-02-01T00:00:00Z"),
        deactivatedAt: new Date("2026-03-01T00:00:00Z"),
        carvdActivatedAt: null,
      });
      await expect(
        context.licenses.activateInstallation({
          keyHmac: licenseKeyHmac("Test-Key", "synthetic-key-pepper"),
          deviceIdHash: "a".repeat(64),
          deviceName: "Available Slot",
          at: new Date("2026-11-16T00:00:00Z"),
        }),
      ).resolves.toMatchObject({ migrationReplacement: false });
      expect(
        await context.commerce.applyLegacyManifest(source, "apply"),
      ).toMatchObject({
        ok: true,
        skipped: { activations: 1 },
        updated: { activations: 0 },
      });
    });
    it.each([false, true])(
      "preserves Carvd-owned instance state after provider changes (deactivated: %s)",
      async (deactivated) => {
        const source = manifest();
        source.licenses[0]!.sourceUpdatedAt = "2026-01-01T00:00:00Z";
        source.instances.push({
          id: "legacy-1",
          licenseId: "license-1",
          deviceName: "Old Device",
          activatedAt: "2026-01-01T00:00:00Z",
          deactivatedAt: null,
        });
        await context.commerce.applyLegacyManifest(source, "apply");
        const input = {
          keyHmac: licenseKeyHmac("Test-Key", "synthetic-key-pepper"),
          deviceIdHash: "a".repeat(64),
          deviceName: "Carvd Device",
          legacyInstanceId: "legacy-1",
          at: new Date("2026-11-16T00:00:00Z"),
        };
        await context.licenses.activateInstallation(input);
        if (deactivated) await context.licenses.deactivateInstallation(input);
        const before = await context.db.select().from(activations);
        expect(before[0]).toMatchObject({
          deviceName: "Carvd Device",
          deviceIdHash: "a".repeat(64),
          carvdActivatedAt: input.at,
          deactivatedAt: deactivated ? input.at : null,
        });
        source.instances[0]!.deviceName = "Changed Provider Device";
        source.licenses[0]!.sourceUpdatedAt = "2026-02-01T00:00:00Z";
        source.instances[0]!.activatedAt = "2026-02-01T00:00:00Z";
        source.instances[0]!.deactivatedAt = deactivated
          ? null
          : "2026-03-01T00:00:00Z";
        for (const mode of ["dry-run", "apply"] as const) {
          expect(
            await context.commerce.applyLegacyManifest(source, mode),
          ).toMatchObject({
            ok: true,
            skipped: { activations: 1 },
            updated: { activations: 0 },
          });
          expect(await context.db.select().from(activations)).toEqual(before);
        }
      },
    );
    it.each([false, true])(
      "rejects imported instance association changes atomically (Carvd-owned: %s)",
      async (carvdOwned) => {
        const source = manifest();
        source.instances.push({
          id: "legacy-1",
          licenseId: "license-1",
          deviceName: "Old Device",
          activatedAt: "2026-01-01T00:00:00Z",
          deactivatedAt: null,
        });
        await context.commerce.applyLegacyManifest(source, "apply");
        if (carvdOwned)
          await context.licenses.activateInstallation({
            keyHmac: licenseKeyHmac("Test-Key", "synthetic-key-pepper"),
            deviceIdHash: "a".repeat(64),
            deviceName: "Carvd Device",
            legacyInstanceId: "legacy-1",
            at: new Date("2026-11-16T00:00:00Z"),
          });
        const before = await context.db.select().from(activations);
        source.customers[0]!.displayName = "Must Not Apply";
        source.licenses.push({
          ...source.licenses[0]!,
          id: "license-2",
          key: "Second-Key",
        });
        source.instances[0]!.licenseId = "license-2";
        source.instances.push({ ...source.instances[0]!, id: "legacy-2" });
        for (const mode of ["dry-run", "apply"] as const) {
          expect(
            await context.commerce.applyLegacyManifest(source, mode),
          ).toMatchObject({
            ok: false,
            conflicts: [{ code: "association_conflict", recordId: "legacy-1" }],
          });
          expect(await context.db.select().from(activations)).toEqual(before);
          expect(
            (
              await context.db.execute(
                sql`select count(*)::int as n from licenses`,
              )
            ).rows[0]?.n,
          ).toBe(1);
          expect(
            (await context.db.execute(sql`select display_name from customers`))
              .rows[0]?.display_name,
          ).toBe("Test Buyer");
        }
      },
    );
    it("does not replay an old import over a migrated or deactivated activation", async () => {
      const source = manifest();
      source.instances.push({
        id: "legacy-1",
        licenseId: "license-1",
        deviceName: "Old Device",
        activatedAt: "2026-01-01T00:00:00Z",
        deactivatedAt: null,
      });
      await context.commerce.applyLegacyManifest(source, "apply");
      const input = {
        keyHmac: licenseKeyHmac("Test-Key", "synthetic-key-pepper"),
        deviceIdHash: "a".repeat(64),
        deviceName: "New Device",
        legacyInstanceId: "legacy-1",
        at: new Date(),
      };
      await context.licenses.activateInstallation(input);
      await context.licenses.deactivateInstallation(input);
      await context.commerce.applyLegacyManifest(source, "apply");
      expect(
        (
          await context.db.execute(
            sql`select count(*)::int as n from activations where deactivated_at is null`,
          )
        ).rows[0]?.n,
      ).toBe(0);
    });
    it("deduplicates concurrent provider events and refunds atomically", async () => {
      const event = {
        provider: "lemonsqueezy" as const,
        eventFingerprint: "f".repeat(64),
        eventType: "license_key_created",
        resourceId: "license-1",
        payloadSha256: "a".repeat(64),
        receivedAt: new Date(),
        mutation: { type: "upsert" as const, manifest: manifest() },
      };
      const results = await Promise.all([
        context.commerce.applyProviderEvent(event),
        context.commerce.applyProviderEvent(event),
      ]);
      expect(results.map((r) => r.processed).sort()).toEqual([false, true]);
      const refund = {
        ...event,
        eventFingerprint: "e".repeat(64),
        eventType: "order_refunded",
        mutation: {
          type: "refund" as const,
          providerOrderId: "order-1",
          at: new Date(),
        },
      };
      expect(await context.commerce.applyProviderEvent(refund)).toMatchObject({
        processed: true,
      });
      expect(
        (await context.db.execute(sql`select status from purchases`)).rows[0]
          ?.status,
      ).toBe("refunded");
      expect(
        (await context.db.execute(sql`select status from entitlements`)).rows[0]
          ?.status,
      ).toBe("revoked");
      expect(
        (await context.db.execute(sql`select status from licenses`)).rows[0]
          ?.status,
      ).toBe("revoked");
      expect(
        (
          await context.db.execute(
            sql`select count(*)::int as n from provider_events where processed_at is not null`,
          )
        ).rows[0]?.n,
      ).toBe(2);
    });
    it("namespaces normalized commerce snapshots by provider without provider-specific event parsing", async () => {
      await context.commerce.applyLegacyManifest(manifest(), "apply");
      const snapshot = {
        ...manifest("Manual-Key"),
        provider: "manual" as const,
      };
      await expect(
        context.commerce.applyProviderEvent({
          provider: "manual",
          eventFingerprint: "b".repeat(64),
          eventType: "synthetic_grant",
          resourceId: "license-1",
          payloadSha256: "c".repeat(64),
          receivedAt: new Date(),
          mutation: { type: "upsert", manifest: snapshot },
        }),
      ).resolves.toMatchObject({ processed: true });
      expect(
        (
          await context.db.execute(
            sql`select count(*)::int as n from purchases`,
          )
        ).rows[0]?.n,
      ).toBe(2);
      expect(
        (
          await context.db.execute(
            sql`select count(*)::int as n from customers`,
          )
        ).rows[0]?.n,
      ).toBe(2);
      expect(
        (await context.db.execute(sql`select count(*)::int as n from products`))
          .rows[0]?.n,
      ).toBe(1);
    });
    it("rolls back event deduplication markers when an import conflicts", async () => {
      const source = manifest();
      source.orders[0]!.customerId = "missing";
      await expect(
        context.commerce.applyProviderEvent({
          provider: "lemonsqueezy",
          eventFingerprint: "f".repeat(64),
          eventType: "license_key_created",
          resourceId: "license-1",
          payloadSha256: "a".repeat(64),
          receivedAt: new Date(),
          mutation: { type: "upsert", manifest: source },
        }),
      ).rejects.toMatchObject({ code: "import_conflict" });
      expect(
        (
          await context.db.execute(
            sql`select count(*)::int as n from provider_events`,
          )
        ).rows[0]?.n,
      ).toBe(0);
    });
    it("rolls back earlier customer, purchase and grant writes when a late database write fails", async () => {
      await context.db.execute(
        sql`alter table licenses add constraint integration_reject_license check (source_license_id <> 'license-1')`,
      );
      try {
        await expect(
          context.commerce.applyLegacyManifest(manifest(), "apply"),
        ).rejects.toThrow();
      } finally {
        await context.db.execute(
          sql`alter table licenses drop constraint integration_reject_license`,
        );
      }
      for (const table of [
        "customers",
        "purchases",
        "entitlements",
        "licenses",
      ]) {
        const rows = await context.db.execute(
          sql.raw(`select count(*)::int as n from ${table}`),
        );
        expect(rows.rows[0]?.n).toBe(0);
      }
    });
    it("enforces foreign keys, provider/source uniqueness, positive limits and hash-only storage", async () => {
      await context.commerce.applyLegacyManifest(manifest(), "apply");
      await expect(
        context.db.execute(sql`update licenses set activation_limit = -1`),
      ).rejects.toThrow();
      await expect(
        context.db.execute(sql`update licenses set key_hmac = 'plaintext'`),
      ).rejects.toThrow();
      await expect(
        context.db.execute(
          sql`update customers set email_hash = 'buyer@example.invalid'`,
        ),
      ).rejects.toThrow();
      await expect(
        context.db.execute(
          sql`update purchases set customer_id = gen_random_uuid()`,
        ),
      ).rejects.toThrow();
      await expect(
        context.db.execute(
          sql`insert into purchases select gen_random_uuid(), customer_id, plan_id, provider, provider_order_id, status, purchased_at, refunded_at from purchases`,
        ),
      ).rejects.toThrow();
      await expect(
        context.db.execute(
          sql`insert into entitlements select gen_random_uuid(), customer_id, code, source_type, source_id, status, starts_at, ends_at from entitlements`,
        ),
      ).rejects.toThrow();
      await expect(
        context.db.execute(
          sql`insert into products select gen_random_uuid(), code, name from products`,
        ),
      ).rejects.toThrow();
      await expect(
        context.db.execute(
          sql`insert into plans select gen_random_uuid(), product_id, code, billing_type from plans`,
        ),
      ).rejects.toThrow();
      await context.db.execute(
        sql`update customers set stripe_customer_id = 'synthetic-provider-customer'`,
      );
      await expect(
        context.db.execute(
          sql`insert into customers (id, email_hash, display_name, stripe_customer_id) select gen_random_uuid(), email_hash, display_name, stripe_customer_id from customers`,
        ),
      ).rejects.toThrow();
      await expect(
        context.db.execute(
          sql`insert into licenses (id, customer_id, entitlement_id, key_hmac, key_last_four, activation_limit, status, source, source_license_id) select gen_random_uuid(), customer_id, entitlement_id, ${"c".repeat(64)}, key_last_four, activation_limit, status, source, source_license_id from licenses`,
        ),
      ).rejects.toThrow();
      await expect(
        context.db.execute(
          sql`insert into licenses (id, customer_id, entitlement_id, key_hmac, key_last_four, activation_limit, status, source, source_license_id) select gen_random_uuid(), customer_id, entitlement_id, key_hmac, key_last_four, activation_limit, status, source, 'other-license' from licenses`,
        ),
      ).rejects.toThrow();
    });
  },
);
