import { createHash, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  integrationContext,
  manifest,
} from "../../test/integration/database-helper";
import { AuditService } from "../admin/audit.service";
import { Configuration } from "../config/configuration";
import {
  LicenseKeyGenerator,
  isGeneratedLicenseKey,
} from "../licensing/license-key-generator";
import { FieldEncryptionService } from "../security/field-encryption.service";
import { LicenseKeyService } from "../security/license-key.service";
import { AdminRepository } from "./admin.repository";
import { RecoveryRepository } from "./recovery.repository";
import {
  activations,
  customers,
  entitlements,
  licenses,
  licenseSecrets,
} from "./schema";

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "audited license administration",
  () => {
    let c: Awaited<ReturnType<typeof integrationContext>>;
    const generator = new LicenseKeyGenerator();
    let encryption: FieldEncryptionService, keys: LicenseKeyService;
    let admin: AdminRepository, customerId: string, legacyId: string;
    let actorId: string;
    const command = () => ({
      actorId,
      requestId: randomUUID(),
      idempotencyKey: randomUUID(),
    });
    const issue = () => ({ ...command(), customerId, activationLimit: 3 });
    const replace = () => ({ ...command(), licenseId: legacyId });
    async function events() {
      return (
        await c.db.execute(
          sql`select action, target_type, target_id, request_id, metadata, created_at from admin_audit_events where actor_id=${actorId}`,
        )
      ).rows;
    }
    async function providerLicenseUpdate(
      status: "active" | "disabled" | "revoked",
      version: string,
    ) {
      const update = manifest();
      const license = update.licenses[0]!;
      license.status = status;
      license.sourceUpdatedAt = version;
      await c.commerce.applyProviderEvent({
        provider: "lemonsqueezy",
        eventType: "license_key_updated",
        resourceId: license.id,
        receivedAt: new Date(),
        payloadSha256: "f".repeat(64),
        eventFingerprint: randomUUID(),
        mutation: { type: "upsert", manifest: update },
      });
    }
    const activate = (keyHmac: string) =>
      c.licenses.activateInstallation({
        keyHmac,
        deviceIdHash: "a".repeat(64),
        deviceName: "Workbench",
        at: new Date(),
      });
    const allLicenses = () => c.db.select().from(licenses);
    async function counts() {
      return (
        await c.db.execute(
          sql`select (select count(*) from licenses)::int as licenses,(select count(*) from entitlements)::int as grants,(select count(*) from license_secrets)::int as secrets`,
        )
      ).rows[0];
    }
    beforeAll(async () => {
      c = await integrationContext();
      const config = new Configuration();
      encryption = new FieldEncryptionService(config);
      keys = new LicenseKeyService(config);
      const recovery = new RecoveryRepository(encryption, config);
      admin = new AdminRepository(
        { get: () => c.db },
        keys,
        generator,
        recovery,
        new AuditService(),
      );
    });
    beforeEach(async () => {
      vi.restoreAllMocks();
      await c.reset();
      await c.commerce.applyLegacyManifest(manifest(), "apply");
      customerId = (await c.db.select().from(customers))[0]!.id;
      legacyId = (await allLicenses())[0]!.id;
      actorId = randomUUID();
    });
    afterAll(async () => {
      vi.restoreAllMocks();
      await c?.close();
    });
    it("issues an active complimentary grant with only HMAC, suffix and authenticated recovery storage", async () => {
      const input = issue();
      const result = await admin.issueLicense(input);
      const license = (
        await c.db
          .select()
          .from(licenses)
          .where(eq(licenses.id, result.licenseId))
      )[0]!;
      const secret = (
        await c.db
          .select()
          .from(licenseSecrets)
          .where(eq(licenseSecrets.licenseId, license.id))
      )[0]!;
      const plaintext = encryption.decrypt(
        { entityType: "license", entityId: license.id, field: "key" },
        secret,
      );
      expect(isGeneratedLicenseKey(plaintext)).toBe(true);
      expect(
        license.keyHmac ===
          keys.lookup(plaintext.toLowerCase()).generatedKeyHmac,
      ).toBe(true);
      expect(license.keyLastFour === plaintext.slice(-4)).toBe(true);
      expect(
        JSON.stringify([license, secret, result, await events()]).includes(
          plaintext,
        ),
      ).toBe(false);
      expect(license).toMatchObject({
        source: "manual",
        activationLimit: 3,
        status: "active",
        customerId,
      });
      expect(
        (
          await c.db
            .select()
            .from(entitlements)
            .where(eq(entitlements.id, license.entitlementId))
        )[0],
      ).toMatchObject({
        customerId,
        code: "desktop_v1",
        sourceType: "manual",
        status: "active",
      });
      expect(await events()).toEqual([
        {
          action: "license.issue",
          target_type: "customer",
          target_id: customerId,
          request_id: createHash("sha256")
            .update("admin-request-id\0" + input.requestId)
            .digest("hex"),
          created_at: expect.anything(),
          metadata: { licenseId: license.id, activationLimit: 3 },
        },
      ]);
    });
    it("correlates requests without persisting a legacy license key supplied as a request ID", async () => {
      const legacyKey = randomUUID();
      const key = manifest(legacyKey);
      key.licenses[0]!.id = "legacy-for-correlation";
      await c.commerce.applyLegacyManifest(key, "apply");
      for (let i = 0; i < 2; i++)
        await admin.issueLicense({ ...issue(), requestId: legacyKey });
      const rows = await events();
      expect(rows).toHaveLength(2);
      expect(JSON.stringify(rows).includes(legacyKey)).toBe(false);
      expect(rows[0]!.request_id).toEqual(rows[1]!.request_id);
    });
    it.each(["disabled", "revoked"] as const)(
      "propagates a fresh provider %s restriction along the replaced key's chain only",
      async (status) => {
        const initial = manifest();
        const source = initial.licenses[0]!;
        source.sourceUpdatedAt = "2026-11-02T01:00:00Z";
        const sibling = { ...source, id: "sibling", key: randomUUID() };
        initial.licenses.push(sibling);
        await c.commerce.applyLegacyManifest(initial, "apply");
        const middle = await admin.replaceLicense(replace());
        const current = await admin.replaceLicense({
          ...replace(),
          licenseId: middle.licenseId,
        });
        const row = (await allLicenses()).find(
          (r) => r.id === current.licenseId,
        )!;
        await providerLicenseUpdate(status, "2026-11-02T00:00:00Z");
        await expect(activate(row.keyHmac)).resolves.toMatchObject({
          licenseId: current.licenseId,
        });
        const preview = manifest();
        Object.assign(preview.licenses[0]!, {
          status,
          sourceUpdatedAt: "2026-11-02T02:00:00Z",
        });
        const dryRun = await c.commerce.applyLegacyManifest(preview, "dry-run");
        expect.soft(dryRun.updated.licenses).toBe(2);
        expect((await allLicenses()).find((r) => r.id === row.id)?.status).toBe(
          "active",
        );
        await providerLicenseUpdate(status, "2026-11-02T02:00:00Z");
        await expect
          .soft(activate(row.keyHmac))
          .rejects.toThrow(
            status === "disabled" ? "license_disabled" : "license_revoked",
          );
        const stored = await allLicenses();
        expect.soft(stored.find((r) => r.id === row.id)?.status).toBe(status);
        expect(
          stored
            .filter((r) => [middle.licenseId, legacyId].includes(r.id))
            .map((r) => r.status),
        ).toEqual(["revoked", "revoked"]);
        await expect(
          activate(keys.licenseKeyHmac(sibling.key)),
        ).resolves.toMatchObject({ customerId });
        expect(await c.db.select().from(entitlements)).toMatchObject([
          { status: "active" },
        ]);
      },
    );
    it.each(["none", "admin revocation", "order refund"] as const)(
      "restores a provider-disabled successor after fresh enable subject to independent authority: %s",
      async (withdrawal) => {
        const initial = manifest();
        const sibling = {
          ...initial.licenses[0]!,
          id: "sibling",
          key: randomUUID(),
        };
        initial.licenses.push(sibling);
        await c.commerce.applyLegacyManifest(initial, "apply");
        const middle = await admin.replaceLicense(replace());
        const current = await admin.replaceLicense({
          ...replace(),
          licenseId: middle.licenseId,
        });
        const key = (await allLicenses()).find(
          (row) => row.id === current.licenseId,
        )!.keyHmac;
        await providerLicenseUpdate("disabled", "2026-11-02T00:00:00.000002Z");
        await providerLicenseUpdate("active", "2026-11-02T00:00:00.000001Z");
        await expect(activate(key)).rejects.toThrow("license_disabled");
        if (withdrawal === "admin revocation") {
          // The protected admin endpoint is Task 4. Seed its independent terminal state.
          await c.db
            .update(licenses)
            .set({ status: "revoked" })
            .where(eq(licenses.id, current.licenseId));
        }
        if (withdrawal === "order refund") {
          await c.commerce.applyProviderEvent({
            provider: "lemonsqueezy",
            eventType: "order_refunded",
            resourceId: "order-1",
            receivedAt: new Date(),
            payloadSha256: "c".repeat(64),
            eventFingerprint: randomUUID(),
            mutation: {
              type: "refund",
              providerOrderId: "order-1",
              at: new Date(),
            },
          });
        }
        await providerLicenseUpdate("active", "2026-11-02T00:00:00.000003Z");
        const statuses = new Map(
          (await allLicenses()).map((row) => [row.id, row.status]),
        );
        expect(statuses.get(legacyId)).toBe("revoked");
        expect(statuses.get(middle.licenseId)).toBe("revoked");
        const siblingActivation = activate(keys.licenseKeyHmac(sibling.key));
        if (withdrawal === "order refund")
          await expect(siblingActivation).rejects.toThrow("license_revoked");
        else
          await expect(siblingActivation).resolves.toMatchObject({
            customerId,
          });
        if (withdrawal === "none") {
          await expect(activate(key)).resolves.toMatchObject({
            licenseId: current.licenseId,
          });
          await expect(
            admin.replaceLicense({
              ...replace(),
              licenseId: current.licenseId,
            }),
          ).resolves.toHaveProperty("licenseId");
        } else {
          await expect(activate(key)).rejects.toThrow("license_revoked");
          await expect(
            admin.replaceLicense({
              ...replace(),
              licenseId: current.licenseId,
            }),
          ).rejects.toThrow("license_not_replaceable");
        }
      },
    );
    it("replaces an imported license once, retains activation history and the offline limitation across import replay", async () => {
      const [before] = await allLicenses();
      await c.db.insert(activations).values({
        licenseId: legacyId,
        deviceIdHash: "a".repeat(64),
        deviceName: "Example",
        carvdActivatedAt: new Date(),
      });
      const input = replace();
      const [first, again] = await Promise.all([
        admin.replaceLicense(input),
        admin.replaceLicense({ ...input, requestId: randomUUID() }),
      ]);
      expect(first).toEqual(again);
      const replay = manifest();
      replay.licenses[0]!.sourceUpdatedAt = "2026-11-01T00:00:00Z";
      expect((await c.commerce.applyLegacyManifest(replay, "apply")).ok).toBe(
        true,
      );
      expect(await allLicenses()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: legacyId,
            status: "revoked",
            replacedByLicenseId: first.licenseId,
          }),
          expect.objectContaining({
            id: first.licenseId,
            status: "active",
            customerId,
            activationLimit: before!.activationLimit,
            entitlementId: before!.entitlementId,
          }),
        ]),
      );
      expect(await c.db.select().from(activations)).toHaveLength(1);
      expect((await events()).map((row) => row.metadata)).toEqual([
        {
          successorLicenseId: first.licenseId,
          offlineCertificatesRemainValid: true,
        },
      ]);
      await expect(admin.replaceLicense(replace())).rejects.toThrow(
        "license_not_replaceable",
      );
      expect(await counts()).toEqual({ licenses: 2, grants: 1, secrets: 2 });
    });
    it("serializes concurrent retries, conflicts on changed payload and scopes keys by actor, action and target", async () => {
      const input = issue();
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          admin.issueLicense({ ...input, requestId: randomUUID() }),
        ),
      );
      expect(new Set(results.map((r) => r.licenseId)).size).toBe(1);
      await expect(
        admin.issueLicense({ ...input, activationLimit: 4 }),
      ).rejects.toThrow("idempotency_conflict");
      await admin.issueLicense({ ...input, actorId: randomUUID() });
      const [other] = await c.db
        .insert(customers)
        .values({ emailHash: "c".repeat(64), displayName: "Other" })
        .returning();
      await admin.issueLicense({ ...input, customerId: other!.id });
      await admin.replaceLicense({
        ...input,
        licenseId: results[0]!.licenseId,
      });
      expect(await events()).toHaveLength(3);
      expect(await counts()).toEqual({ licenses: 5, grants: 4, secrets: 5 });
    });
    it("shares a complimentary issuance limit across administrators for the same customer", async () => {
      for (let i = 0; i < 3; i++)
        await admin.issueLicense({ ...issue(), actorId: randomUUID() });
      const fourth = { ...issue(), actorId: randomUUID() };
      await expect(admin.issueLicense(fourth)).rejects.toMatchObject({
        status: 429,
      });
      const [other] = await c.db
        .insert(customers)
        .values({ emailHash: "d".repeat(64), displayName: "Other customer" })
        .returning({ id: customers.id });
      await expect(
        admin.issueLicense({ ...fourth, customerId: other!.id }),
      ).resolves.toMatchObject({ licenseId: expect.any(String) });
    });
    it("retries only actual key collisions and rolls back cleanly on exhaustion without returning key material", async () => {
      const duplicate = generator.generate();
      const distinct = generator.generate();
      const generate = vi
        .spyOn(generator, "generate")
        .mockReturnValue(duplicate);
      await admin.issueLicense(issue());
      generate.mockReturnValueOnce(duplicate).mockReturnValueOnce(distinct);
      await admin.issueLicense(issue());
      const before = await counts();
      await expect(admin.issueLicense(issue())).rejects.toThrow(
        /^license_generation_unavailable$/,
      );
      expect(await counts()).toEqual(before);
      expect(await events()).toHaveLength(2);
    });
    it("refuses replacement of a withdrawn grant or disabled license", async () => {
      await c.db.update(entitlements).set({ status: "suspended" });
      await expect(admin.replaceLicense(replace())).rejects.toThrow(
        "license_not_replaceable",
      );
      await c.db.update(entitlements).set({ status: "active" });
      await c.db.update(licenses).set({ status: "disabled" });
      await expect(admin.replaceLicense(replace())).rejects.toThrow(
        "license_not_replaceable",
      );
      expect(await events()).toHaveLength(0);
    });
    it("rolls back a mutation and its idempotency receipt when the actual audit insert fails; permits a subsequent retry", async () => {
      await c.db.execute(
        sql`create function test_reject_audit() returns trigger language plpgsql as $$ begin raise exception 'forced failure'; end $$`,
      );
      await c.db.execute(
        sql`create trigger test_reject before insert on admin_audit_events for each row execute function test_reject_audit()`,
      );
      const input = replace(),
        before = await counts();
      try {
        await expect(admin.replaceLicense(input)).rejects.toThrow();
        expect(await counts()).toEqual(before);
        expect((await allLicenses())[0]!.status).toBe("active");
        expect(await events()).toHaveLength(0);
      } finally {
        await c.db.execute(sql`drop function test_reject_audit() cascade`);
      }
      expect((await admin.replaceLicense(input)).licenseId).not.toBe(legacyId);
    });
    it("rejects a concurrent replacement with a distinct idempotency key after the first commits", async () => {
      const results = await Promise.allSettled([
        admin.replaceLicense(replace()),
        admin.replaceLicense(replace()),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
      expect(await events()).toHaveLength(1);
      expect(await counts()).toEqual({ licenses: 2, grants: 1, secrets: 2 });
    });
    it("does not store a grant, license or audit receipt when recovery encryption fails", async () => {
      const input = issue();
      const before = await counts();
      vi.spyOn(encryption, "encrypt").mockImplementationOnce(() => {
        throw new Error("encryption_unavailable");
      });
      await expect(admin.issueLicense(input)).rejects.toThrow(
        "encryption_unavailable",
      );
      expect(await counts()).toEqual(before);
      expect(await events()).toHaveLength(0);
      await admin.issueLicense(input);
      expect(await events()).toHaveLength(1);
    });
    it("rejects arbitrary metadata fields at the database boundary", async () => {
      await admin.issueLicense(issue());
      await expect(
        c.db
          .execute(sql`insert into admin_audit_events (actor_id, action, target_type, target_id, request_id, idempotency_hash, payload_hash, result_id, metadata)
      select actor_id,action,target_type,target_id,request_id,repeat('0',64),payload_hash,result_id,metadata || '{"secret":"forbidden"}'::jsonb from admin_audit_events where actor_id=${actorId}`),
      ).rejects.toThrow();
      expect(await events()).toHaveLength(1);
    });
    it("protects audit history against UPDATE, DELETE and TRUNCATE", async () => {
      await admin.issueLicense(issue());
      for (const statement of [
        sql`update admin_audit_events set action=action where actor_id=${actorId}`,
        sql`delete from admin_audit_events where actor_id=${actorId}`,
        sql`truncate admin_audit_events`,
      ]) {
        await expect(c.db.execute(statement)).rejects.toThrow();
      }
      expect(await events()).toHaveLength(1);
    });
  },
);
