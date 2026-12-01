import { randomUUID } from "node:crypto";
import { AdminRepository } from "../database/admin.repository";
import { LicenseKeyGenerator } from "./license-key-generator";
import { customers } from "../database/schema";
import type { INestApplication } from "@nestjs/common";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { sql } from "drizzle-orm";
import request from "supertest";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createApp } from "../main";
import {
  DRIZZLE_DATABASE,
  type DatabaseAccess,
} from "../database/database.provider";
import {
  integrationContext,
  manifest,
} from "../../test/integration/database-helper";
import { verifyTestCertificate } from "../../test/helpers/certificate-verifier";

const keys = generateKeyPairSync("ed25519");
const installationId = "991e3058-70f6-4d37-81af-50ba9bff07cc";
const otherInstallationId = "271376e6-f9fe-43b5-89fd-29a9579d777c";
const input = {
  licenseKey: "Test-Key",
  installationId,
  deviceName: "Workbench",
};
const identity = { licenseKey: input.licenseKey, installationId };
const subject =
  "8787a3dfc27016efec737a468c8a1a92491710e26cb22524f08026f5622033c0";
const databaseHash = createHmac("sha256", "synthetic-device-pepper")
  .update(installationId)
  .digest("hex");

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "licensing HTTP and Postgres contracts",
  () => {
    let context: Awaited<ReturnType<typeof integrationContext>>;
    let app: INestApplication;
    beforeAll(async () => {
      context = await integrationContext();
      vi.stubEnv("DATABASE_URL", context.databaseUrl);
      vi.stubEnv("LICENSE_SIGNING_KEY_ID", "integration-key");
      vi.stubEnv(
        "LICENSE_SIGNING_PRIVATE_KEY",
        keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      );
      app = await createApp();
      await app.init();
    });
    beforeEach(async () => {
      await context.reset();
      await context.commerce.applyLegacyManifest(manifest(), "apply");
    });
    afterAll(async () => {
      await app?.close();
      await context?.close();
      vi.unstubAllEnvs();
    });

    const post = (route: string, body: object) =>
      request(app.getHttpServer()).post(`/v1/licenses/${route}`).send(body);
    const assertCode = (
      response: { body: unknown; headers: Record<string, string> },
      code: string,
    ) => {
      expect(response.body).toEqual({
        error: { code, message: expect.any(String) },
        requestId: response.headers["x-request-id"],
      });
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(JSON.stringify(response.body)).not.toMatch(
        /Test-Key|customer|synthetic|991e3058/,
      );
    };

    it("accepts mixed-case Carvd keys on all three routes while imported keys with identical syntax keep their historical HMAC", async () => {
      const generator = new LicenseKeyGenerator();
      const generated = generator.generate();
      const imported = generator.generate();
      await context.reset();
      const source = manifest(imported.toLowerCase());
      await context.commerce.applyLegacyManifest(source, "apply");
      const legacy = (
        await context.db.execute(sql`select key_hmac from licenses`)
      ).rows[0]!;
      expect(
        legacy.key_hmac ===
          createHmac("sha256", "synthetic-key-pepper")
            .update(imported.toLowerCase())
            .digest("hex"),
      ).toBe(true);
      await post("activate", { ...input, licenseKey: imported }).expect(400);
      await post("activate", {
        ...input,
        licenseKey: imported.toLowerCase(),
      }).expect(200);
      const [buyer] = await context.db.select().from(customers);
      const spy = vi
        .spyOn(app.get(LicenseKeyGenerator), "generate")
        .mockReturnValueOnce(generated);
      try {
        const { licenseId } = await app.get(AdminRepository).issueLicense({
          customerId: buyer!.id,
          actorId: randomUUID(),
          requestId: randomUUID(),
          idempotencyKey: randomUUID(),
          activationLimit: 1,
        });
        const activated = await post("activate", {
          ...input,
          licenseKey: generated.toLowerCase(),
        }).expect(200);
        expect(activated.body.licenseId).toBe(licenseId);
        await post("validate", {
          ...identity,
          licenseKey: generated.toLowerCase(),
        }).expect(200);
        await post("deactivate", {
          ...identity,
          licenseKey: generated.toLowerCase(),
        }).expect(200);
        await post("validate", { ...identity, licenseKey: generated }).expect(
          404,
        );
      } finally {
        spy.mockRestore();
      }
    });

    it("activates, retries, validates, deactivates, and releases the slot using only hashes", async () => {
      const activated = await post("activate", {
        ...input,
        licenseKey: " Test-Key ",
      }).expect(200);
      expect(activated.body).toEqual({
        licenseId: expect.any(String),
        activationId: expect.any(String),
        certificate: expect.any(String),
      });
      const payload = verifyTestCertificate(
        activated.body.certificate,
        { "integration-key": keys.publicKey },
        subject,
      );
      expect(payload).toEqual({
        version: 1,
        licenseId: activated.body.licenseId,
        deviceSubject: subject,
        entitlements: ["desktop_v1"],
        productScope: "carvd-studio:1.x",
        issuedAt: expect.any(String),
      });
      expect(Math.abs(Date.now() - Date.parse(payload.issuedAt))).toBeLessThan(
        10_000,
      );
      const retry = await post("activate", {
        ...input,
        installationId: installationId.toUpperCase(),
      }).expect(200);
      expect(retry.body.activationId).toBe(activated.body.activationId);
      expect((await post("validate", identity).expect(200)).body).toEqual({
        valid: true,
        licenseId: activated.body.licenseId,
        activationId: activated.body.activationId,
        entitlements: ["desktop_v1"],
      });
      const persisted = await context.db.execute(
        sql`select key_hmac, device_id_hash from licenses join activations on licenses.id = activations.license_id`,
      );
      expect(persisted.rows).toEqual([
        {
          key_hmac: createHmac("sha256", "synthetic-key-pepper")
            .update("Test-Key")
            .digest("hex"),
          device_id_hash: databaseHash,
        },
      ]);
      for (let attempt = 0; attempt < 2; attempt++)
        expect((await post("deactivate", identity).expect(200)).body).toEqual({
          deactivated: true,
        });
      assertCode(
        await post("validate", identity).expect(404),
        "activation_not_found",
      );
      await post("activate", {
        ...input,
        installationId: otherInstallationId,
      }).expect(200);
    });

    it("rolls back the slot when signing fails and withholds the certificate when history cannot commit", async () => {
      const privateKey = process.env.LICENSE_SIGNING_PRIVATE_KEY!;
      vi.stubEnv("LICENSE_SIGNING_PRIVATE_KEY", "unusable");
      try {
        assertCode(await post("activate", input).expect(500), "internal_error");
      } finally {
        vi.stubEnv("LICENSE_SIGNING_PRIVATE_KEY", privateKey);
      }
      expect(
        (await context.db.execute(sql`select id from activations`)).rows,
      ).toEqual([]);
      expect(
        (await context.db.execute(sql`select * from certificate_issuances`))
          .rows,
      ).toEqual([]);
      await context.db.execute(
        sql`alter table certificate_issuances add constraint history_write_failure check(false) not valid`,
      );
      try {
        assertCode(await post("activate", input).expect(500), "internal_error");
        expect(
          (await context.db.execute(sql`select id from activations`)).rows,
        ).toEqual([]);
      } finally {
        await context.db.execute(
          sql`alter table certificate_issuances drop constraint history_write_failure`,
        );
      }
      await post("activate", input).expect(200);
      expect(
        (await context.db.execute(sql`select * from certificate_issuances`))
          .rows,
      ).toEqual([
        {
          id: expect.any(String),
          activation_id: expect.any(String),
          issued_at: expect.any(String),
        },
      ]);
    });
    it("permits exactly one concurrent final-slot HTTP winner", async () => {
      const responses = await Promise.all([
        post("activate", input),
        post("activate", { ...input, installationId: otherInstallationId }),
      ]);
      expect(responses.map((response) => response.status).sort()).toEqual([
        200, 409,
      ]);
      assertCode(
        responses.find((response) => response.status === 409)!,
        "activation_limit_reached",
      );
      expect(
        (
          await context.db.execute(
            sql`select id from activations where deactivated_at is null`,
          )
        ).rowCount,
      ).toBe(1);
    });

    it.each(["disabled", "revoked"] as const)(
      "returns stable %s errors without disclosing customer data",
      async (status) => {
        await post("activate", input).expect(200);
        await context.db.execute(sql`update licenses set status = ${status}`);
        for (const route of ["activate", "validate"])
          assertCode(
            await post(route, route === "activate" ? input : identity).expect(
              403,
            ),
            `license_${status}`,
          );
        expect((await post("deactivate", identity).expect(200)).body).toEqual({
          deactivated: true,
        });
      },
    );

    it.each(["expired", "revoked", "future", "wrong-code", "unrelated-grant"])(
      "rejects the license's %s entitlement even when another grant is active",
      async (scenario) => {
        await post("activate", input).expect(200);
        if (scenario === "expired") {
          const database = app.get<DatabaseAccess>(DRIZZLE_DATABASE).get();
          expect((await database.execute(sql`show timezone`)).rows).toEqual([
            { TimeZone: "UTC" },
          ]);
          await context.db.execute(
            sql`update entitlements set ends_at = '2026-01-02T00:00:00Z'`,
          );
        }
        if (scenario === "revoked" || scenario === "unrelated-grant")
          await context.db.execute(
            sql`update entitlements set status = 'revoked'`,
          );
        if (scenario === "future")
          await context.db.execute(
            sql`update entitlements set starts_at = '2099-01-01'`,
          );
        if (scenario === "wrong-code")
          await context.db.execute(
            sql`update entitlements set code = 'cloud_sync'`,
          );
        await context.db.execute(
          sql`insert into entitlements (customer_id, code, source_type, source_id, status) select customer_id, 'desktop_v1', 'manual', gen_random_uuid(), 'active' from licenses`,
        );
        for (const route of ["activate", "validate"])
          assertCode(
            await post(route, route === "activate" ? input : identity).expect(
              403,
            ),
            "entitlement_inactive",
          );
      },
    );

    it("matches an imported activation without consuming a slot", async () => {
      const source = manifest();
      source.instances = [
        {
          id: "legacy-1",
          licenseId: "license-1",
          deviceName: "Old Device",
          activatedAt: "2026-01-01T00:00:00Z",
          deactivatedAt: null,
        },
      ];
      await context.commerce.applyLegacyManifest(source, "apply");
      const imported = (
        await context.db.execute(sql`select id from activations`)
      ).rows[0]!.id;
      const response = await post("activate", {
        ...input,
        legacyInstanceId: "legacy-1",
      }).expect(200);
      expect(response.body.activationId).toBe(imported);
      expect(
        (
          await context.db.execute(
            sql`select id from activations where deactivated_at is null`,
          )
        ).rowCount,
      ).toBe(1);
    });

    it("releases an unmigrated imported slot while inactive without allocating or spending replacement allowance", async () => {
      const source = manifest();
      source.instances = [
        {
          id: "legacy-release",
          licenseId: "license-1",
          deviceName: "Offline Device",
          activatedAt: "2026-01-01T00:00:00Z",
          deactivatedAt: null,
        },
      ];
      await context.commerce.applyLegacyManifest(source, "apply");
      await context.db.execute(sql`update licenses set status = 'disabled'`);
      const release = { ...identity, legacyInstanceId: "legacy-release" };

      for (let attempt = 0; attempt < 2; attempt++)
        expect((await post("deactivate", release).expect(200)).body).toEqual({
          deactivated: true,
        });
      await context.commerce.applyLegacyManifest(source, "apply");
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

    it("keeps an already provider-inactive legacy release authoritative if a later snapshot lists it active", async () => {
      const source = manifest();
      source.instances = [
        {
          id: "legacy-provider-inactive",
          licenseId: "license-1",
          deviceName: "Offline Device",
          activatedAt: "2026-01-01T00:00:00Z",
          deactivatedAt: "2026-02-01T00:00:00Z",
        },
      ];
      await context.commerce.applyLegacyManifest(source, "apply");
      await post("deactivate", {
        ...identity,
        legacyInstanceId: "legacy-provider-inactive",
      }).expect(200);
      source.instances[0]!.deactivatedAt = null;
      await context.commerce.applyLegacyManifest(source, "apply");

      expect(
        await context.db.execute(
          sql`select deactivated_at, carvd_deactivated_at from activations where legacy_instance_id = 'legacy-provider-inactive'`,
        ),
      ).toMatchObject({
        rows: [
          {
            deactivated_at: "2026-02-01 00:00:00+00",
            carvd_deactivated_at: expect.any(String),
          },
        ],
        rowCount: 1,
      });
    });

    it("keeps a released legacy instance inactive when it arrives after deactivation", async () => {
      expect(
        (
          await post("deactivate", {
            ...identity,
            legacyInstanceId: "late-legacy-instance",
          }).expect(200)
        ).body,
      ).toEqual({ deactivated: true });
      const source = manifest();
      source.instances = [
        {
          id: "late-legacy-instance",
          licenseId: "license-1",
          deviceName: "Late Provider Device",
          activatedAt: "2026-01-01T00:00:00Z",
          deactivatedAt: null,
        },
      ];
      await context.commerce.applyLegacyManifest(source, "apply");

      expect(
        await context.db.execute(
          sql`select deactivated_at is not null as released, carvd_deactivated_at is not null as authoritative from activations where legacy_instance_id = 'late-legacy-instance'`,
        ),
      ).toMatchObject({
        rows: [{ released: true, authoritative: true }],
        rowCount: 1,
      });
      expect(
        await context.db.execute(
          sql`select migration_replacement_used_at from licenses`,
        ),
      ).toMatchObject({
        rows: [{ migration_replacement_used_at: null }],
        rowCount: 1,
      });
    });

    it("allows one migration replacement and preserves the consumed allowance after deactivation", async () => {
      const source = manifest();
      source.instances = [
        {
          id: "legacy-1",
          licenseId: "license-1",
          deviceName: "Old Device",
          activatedAt: "2026-01-01T00:00:00Z",
          deactivatedAt: null,
        },
      ];
      await context.commerce.applyLegacyManifest(source, "apply");
      const response = await post("activate", {
        ...input,
        legacyInstanceId: "unmatched",
      }).expect(200);
      expect(
        verifyTestCertificate(
          response.body.certificate,
          { "integration-key": keys.publicKey },
          subject,
        ).entitlements,
      ).toEqual(["desktop_v1"]);
      expect(
        (
          await context.db.execute(
            sql`select id from licenses where migration_replacement_used_at is not null`,
          )
        ).rowCount,
      ).toBe(1);
      await post("deactivate", identity).expect(200);
      assertCode(
        await post("activate", {
          ...input,
          installationId: otherInstallationId,
          legacyInstanceId: "unmatched-again",
        }).expect(409),
        "activation_limit_reached",
      );
    });

    it("does not disclose existence during deactivation and rejects unknown keys for other operations", async () => {
      const unknown = { licenseKey: "Unknown-Key", installationId };
      for (const route of ["activate", "validate"])
        assertCode(
          await post(
            route,
            route === "activate"
              ? { ...unknown, deviceName: "Workbench" }
              : unknown,
          ).expect(400),
          "invalid_license",
        );
      expect((await post("deactivate", unknown).expect(200)).body).toEqual({
        deactivated: true,
      });
      expect(
        (
          await post("deactivate", {
            ...identity,
            installationId: otherInstallationId,
          }).expect(200)
        ).body,
      ).toEqual({ deactivated: true });
    });
  },
);
