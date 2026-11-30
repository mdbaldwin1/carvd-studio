import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Configuration, ConfigurationError } from "./configuration";

afterEach(() => vi.unstubAllEnvs());

describe("lazy server configuration", () => {
  it.each(["production", "preview", "development", "test"])(
    "accepts explicit %s deployment independently of runtime optimization",
    (deployment) => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("CARVD_DEPLOYMENT_ENV", deployment);
      vi.stubEnv("VERCEL_ENV", undefined);
      expect(new Configuration().deploymentEnvironment).toBe(deployment);
    },
  );
  it.each(["production", "preview", "development"])(
    "uses validated Vercel %s deployment when no explicit boundary is set",
    (deployment) => {
      vi.stubEnv("CARVD_DEPLOYMENT_ENV", undefined);
      vi.stubEnv("VERCEL_ENV", deployment);
      expect(new Configuration().deploymentEnvironment).toBe(deployment);
    },
  );
  it.each([
    [undefined, undefined],
    ["private-invalid", undefined],
    ["", undefined],
    [undefined, "private-invalid"],
    ["preview", "production"],
    ["production", "preview"],
  ])(
    "rejects missing/invalid/conflicting commerce boundaries without reflecting values",
    (explicit, vercel) => {
      vi.stubEnv("CARVD_DEPLOYMENT_ENV", explicit);
      vi.stubEnv("VERCEL_ENV", vercel);
      vi.stubEnv("NODE_ENV", "production");
      expect(() => new Configuration().deploymentEnvironment).toThrow(
        ConfigurationError,
      );
      expect(() => new Configuration().deploymentEnvironment).not.toThrow(
        "private-invalid",
      );
    },
  );
  it("refuses bootstrap configuration when a plural provider override reuses its secret", () => {
    const secret = randomBytes(32).toString("hex");
    vi.stubEnv("ADMIN_BOOTSTRAP_HMAC_SECRET", secret);
    vi.stubEnv("ADMIN_BOOTSTRAP_EMAIL_HMAC", "0".repeat(64));
    vi.stubEnv("BETTER_AUTH_SECRETS", "2:" + secret);
    expect(() => new Configuration().adminBootstrap).toThrow(
      ConfigurationError,
    );
  });
  const variables = [
    ["databaseUrl", "DATABASE_URL"],
    ["licenseKeyHmacPepper", "LICENSE_KEY_HMAC_PEPPER"],
    ["deviceIdHmacPepper", "DEVICE_ID_HMAC_PEPPER"],
    ["signingKeyId", "LICENSE_SIGNING_KEY_ID"],
    ["signingPrivateKey", "LICENSE_SIGNING_PRIVATE_KEY"],
    ["lemonSqueezyWebhookSecret", "LEMONSQUEEZY_WEBHOOK_SECRET"],
  ] as const;

  it("can import the module and construct configuration without server secrets", async () => {
    for (const [, variable] of variables) vi.stubEnv(variable, undefined);
    await expect(import("./configuration.js")).resolves.toBeDefined();
    expect(() => new Configuration()).not.toThrow();
  });

  it.each(variables)(
    "rejects missing %s with a named configuration error",
    (getter, variable) => {
      vi.stubEnv(variable, undefined);
      expect(() => new Configuration()[getter]).toThrow(ConfigurationError);
      expect(() => new Configuration()[getter]).toThrow(variable);
    },
  );

  it.each(variables)("rejects blank %s", (getter, variable) => {
    vi.stubEnv(variable, " \t\n");
    expect(() => new Configuration()[getter]).toThrow(ConfigurationError);
  });

  it.each(variables)(
    "reads %s lazily without modifying the configured bytes",
    (getter, variable) => {
      const configuration = new Configuration();
      vi.stubEnv(variable, " fixture-value ");
      expect(configuration[getter]).toBe(" fixture-value ");
    },
  );

  it("keeps license and device peppers separate", () => {
    vi.stubEnv("LICENSE_KEY_HMAC_PEPPER", "license-test-value");
    vi.stubEnv("DEVICE_ID_HMAC_PEPPER", "device-test-value");
    const configuration = new Configuration();
    expect(configuration.licenseKeyHmacPepper).toBe("license-test-value");
    expect(configuration.deviceIdHmacPepper).toBe("device-test-value");
  });
});

describe("encryption configuration", () => {
  const key = randomBytes(32).toString("base64");
  const valid = JSON.stringify([["v1", key]]);
  it.each([
    [undefined, valid],
    ["v1", undefined],
    ["v2", valid],
    ["v1", "bad-json"],
    ["v1", "{}"],
    ["v1", "[]"],
    [
      "v1",
      JSON.stringify([
        ["v1", key],
        ["v1", key],
      ]),
    ],
    ["v1", JSON.stringify([["v1", randomBytes(31).toString("base64")]])],
    ["v1", JSON.stringify([["v1", key + "!"]])],
    [
      "v1",
      JSON.stringify([
        ["v1", key],
        ["", key],
      ]),
    ],
  ])(
    "rejects an invalid configured ring at startup without exposing key material",
    (active, ring) => {
      vi.stubEnv("FIELD_ENCRYPTION_ACTIVE_VERSION", active);
      vi.stubEnv("FIELD_ENCRYPTION_KEY_RING", ring);
      expect(() => new Configuration()).toThrow(ConfigurationError);
      expect(() => new Configuration()).not.toThrow(key);
    },
  );
  it("keeps HMAC validation available without recovery configuration", () => {
    vi.stubEnv("FIELD_ENCRYPTION_ACTIVE_VERSION", undefined);
    vi.stubEnv("FIELD_ENCRYPTION_KEY_RING", undefined);
    vi.stubEnv("LICENSE_KEY_HMAC_PEPPER", "lookup");
    const config = new Configuration();
    expect(config.licenseKeyHmacPepper).toBe("lookup");
    expect(() => config.fieldEncryption).toThrow(ConfigurationError);
  });
});
