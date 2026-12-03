import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Configuration } from "../config/configuration";
import { FieldEncryptionService } from "./field-encryption.service";

afterEach(() => vi.unstubAllEnvs());
const oldKey = randomBytes(32).toString("base64");
const newKey = randomBytes(32).toString("base64");
const context = {
  entityType: "customer",
  entityId: randomUUID(),
  field: "email",
};
const value = " Original@Example.invalid ";
function service(active = "v1", ring = [["v1", oldKey]]) {
  vi.stubEnv("FIELD_ENCRYPTION_ACTIVE_VERSION", active);
  vi.stubEnv("FIELD_ENCRYPTION_KEY_RING", JSON.stringify(ring));
  return new FieldEncryptionService(new Configuration());
}
describe("field encryption", () => {
  it("recovers exact original bytes and uses a fresh 96-bit nonce and full GCM tag", () => {
    const fields = service();
    const a = fields.encrypt(context, value);
    const b = fields.encrypt(context, value);
    expect(fields.decrypt(context, a)).toBe(value);
    expect(Buffer.from(a.nonce, "base64")).toHaveLength(12);
    expect(Buffer.from(a.authTag, "base64")).toHaveLength(16);
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(JSON.stringify(a)).not.toContain(value);
  });
  it.each([
    { entityType: "license" },
    { entityId: randomUUID() },
    { field: "other" },
  ])("authenticates the field context", (change) => {
    const fields = service();
    expect(() =>
      fields.decrypt({ ...context, ...change }, fields.encrypt(context, value)),
    ).toThrow("field_authentication_failed");
  });
  it.each(["nonce", "authTag", "ciphertext"] as const)(
    "rejects a changed %s",
    (field) => {
      const fields = service();
      const encrypted = fields.encrypt(context, value);
      const bytes = Buffer.from(encrypted[field], "base64");
      bytes[0] = bytes[0]! ^ 1;
      expect(() =>
        fields.decrypt(context, {
          ...encrypted,
          [field]: bytes.toString("base64"),
        }),
      ).toThrow("field_authentication_failed");
    },
  );
  it("decrypts old versions after rotation and authenticates the version even for identical key bytes", () => {
    const old = service().encrypt(context, value);
    const rotated = service("v2", [
      ["v1", oldKey],
      ["v2", newKey],
      ["alias", oldKey],
    ]);
    expect(rotated.decrypt(context, old)).toBe(value);
    expect(rotated.encrypt(context, value).keyVersion).toBe("v2");
    expect(() =>
      rotated.decrypt(context, { ...old, keyVersion: "alias" }),
    ).toThrow("field_authentication_failed");
    expect(() =>
      rotated.decrypt(context, { ...old, keyVersion: "unknown" }),
    ).toThrow("field_authentication_failed");
  });
});
