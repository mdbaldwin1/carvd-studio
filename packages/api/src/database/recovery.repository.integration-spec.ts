import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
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
import { Configuration } from "../config/configuration";
import {
  FieldEncryptionService,
  type EncryptedField,
} from "../security/field-encryption.service";
import { licenseKeyHmac } from "../security/license-key.service";

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "recoverable license data",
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
    async function storedFields() {
      const emails = await context.db.execute<
        EncryptedField & { id: string }
      >(sql`
      select customer_id as id, ciphertext, nonce, auth_tag as "authTag", key_version as "keyVersion" from customer_secrets
    `);
      const keys = await context.db.execute<
        EncryptedField & { id: string }
      >(sql`
      select license_id as id, ciphertext, nonce, auth_tag as "authTag", key_version as "keyVersion" from license_secrets
    `);
      return { email: emails.rows[0]!, key: keys.rows[0]! };
    }
    it("stores encrypted original email and normalized key under their persistent UUIDs alongside HMACs, preserving envelopes on replay", async () => {
      const key = randomUUID(),
        source = manifest("  " + key + "  ");
      await context.commerce.applyLegacyManifest(source, "apply");
      const stored = await storedFields();
      const encryption = new FieldEncryptionService(new Configuration());
      expect(
        encryption.decrypt(
          { entityType: "customer", entityId: stored.email.id, field: "email" },
          stored.email,
        ),
      ).toBe(source.customers[0]!.email);
      expect(
        encryption.decrypt(
          { entityType: "license", entityId: stored.key.id, field: "key" },
          stored.key,
        ),
      ).toBe(key);
      expect(
        (await context.db.execute(sql`select key_hmac from licenses`)).rows[0]
          ?.key_hmac,
      ).toBe(licenseKeyHmac(key, "synthetic-key-pepper"));
      expect(JSON.stringify(stored)).not.toContain(key);
      expect(JSON.stringify(stored)).not.toContain(source.customers[0]!.email);
      expect(
        (await context.commerce.applyLegacyManifest(source, "apply")).ok,
      ).toBe(true);
      expect(await storedFields()).toEqual(stored);
    });
    it("never encrypts or writes during dry-run and rolls back the whole apply if license encryption fails", async () => {
      const original = FieldEncryptionService.prototype.encrypt;
      const encrypt = vi
        .spyOn(FieldEncryptionService.prototype, "encrypt")
        .mockImplementation(function (
          this: FieldEncryptionService,
          context,
          plaintext,
        ) {
          if (context.entityType === "license")
            throw new Error("encryption_unavailable");
          return original.call(this, context, plaintext);
        });
      try {
        expect(
          (await context.commerce.applyLegacyManifest(manifest(), "dry-run"))
            .ok,
        ).toBe(true);
        expect(encrypt).not.toHaveBeenCalled();
        await expect(
          context.commerce.applyLegacyManifest(manifest(), "apply"),
        ).rejects.toThrow("encryption_unavailable");
        expect(
          (
            await context.db.execute(
              sql`select (select count(*) from customers)::int as customers, (select count(*) from licenses)::int as licenses, (select count(*) from customer_secrets)::int as emails, (select count(*) from license_secrets)::int as keys`,
            )
          ).rows[0],
        ).toEqual({ customers: 0, licenses: 0, emails: 0, keys: 0 });
      } finally {
        encrypt.mockRestore();
      }
    });
    it.each(["dry-run", "apply"] as const)(
      "counts corrupt stored license HMACs across the database despite an incoming key collision in %s",
      async (mode) => {
        const source = manifest();
        source.licenses.push({
          ...source.licenses[0]!,
          id: "omitted-license",
          key: randomUUID(),
        });
        expect(
          (await context.commerce.applyLegacyManifest(source, "apply")).ok,
        ).toBe(true);
        // Only the persisted lookup hashes change. Both encrypted keys remain authentic.
        await context.db.execute(
          sql`update licenses set key_hmac=encode(sha256(id::text::bytea),'hex')`,
        );
        source.licenses.pop();
        source.licenses[0]!.activationLimit = 2;
        const result = await context.commerce.applyLegacyManifest(source, mode);
        expect(result).toMatchObject({
          ok: false,
          conflicts: [{ code: "key_collision", recordId: "license-1" }],
          recovery: {
            missingCustomerEmails: 0,
            missingLicenseKeys: 0,
            mismatchedCustomerEmails: 0,
            mismatchedLicenseKeys: 2,
          },
        });
        expect(
          (
            await context.db.execute(
              sql`select distinct activation_limit from licenses`,
            )
          ).rows,
        ).toEqual([{ activation_limit: 1 }]);
      },
    );
    it("rejects authentic but wrong recovered values before applying unrelated business changes", async () => {
      const source = manifest();
      await context.commerce.applyLegacyManifest(source, "apply");
      const { key, email } = await storedFields();
      const encryption = new FieldEncryptionService(new Configuration());
      const wrong = encryption.encrypt(
        { entityType: "license", entityId: key.id, field: "key" },
        randomUUID(),
      );
      await context.db.execute(
        sql`update license_secrets set ciphertext=${wrong.ciphertext}, nonce=${wrong.nonce}, auth_tag=${wrong.authTag}`,
      );
      await context.db.execute(
        sql`update customer_secrets set auth_tag=${Buffer.alloc(16).toString("base64")}`,
      );
      source.customers[0]!.displayName = "Must roll back";
      for (const mode of ["dry-run", "apply"] as const) {
        const report = await context.commerce.applyLegacyManifest(source, mode);
        expect(report).toMatchObject({
          ok: false,
          recovery: {
            missingCustomerEmails: 0,
            missingLicenseKeys: 0,
            mismatchedCustomerEmails: 1,
            mismatchedLicenseKeys: 1,
          },
        });
        expect(JSON.stringify(report.recovery)).not.toContain(email.id);
        expect(
          (await context.db.execute(sql`select display_name from customers`))
            .rows[0]?.display_name,
        ).toBe("Test Buyer");
      }
    });
    it("updates recoverable email together with the normalized lookup when an authoritative customer changes address", async () => {
      const source = manifest();
      await context.commerce.applyLegacyManifest(source, "apply");
      const old = await storedFields();
      source.customers[0]!.email = " Updated@Example.invalid ";
      expect(
        (await context.commerce.applyLegacyManifest(source, "apply")).ok,
      ).toBe(true);
      const changed = await storedFields();
      expect(changed.email.ciphertext).not.toBe(old.email.ciphertext);
      expect(changed.key).toEqual(old.key);
      expect(
        new FieldEncryptionService(new Configuration()).decrypt(
          {
            entityType: "customer",
            entityId: changed.email.id,
            field: "email",
          },
          changed.email,
        ),
      ).toBe(source.customers[0]!.email);
      expect(
        (await context.commerce.applyLegacyManifest(source, "dry-run")).ok,
      ).toBe(true);
    });
  },
);
