import { afterEach, describe, expect, it, vi } from "vitest";
import { Configuration, ConfigurationError } from "./configuration";

afterEach(() => vi.unstubAllEnvs());

describe("lazy server configuration", () => {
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
    await expect(import("./configuration")).resolves.toBeDefined();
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
