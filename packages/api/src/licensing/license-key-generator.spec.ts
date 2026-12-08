import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Configuration } from "../config/configuration";
import {
  LicenseKeyService,
  licenseKeyHmac,
} from "../security/license-key.service";
import {
  LicenseKeyGenerator,
  isGeneratedLicenseKey,
} from "./license-key-generator";

vi.mock("node:crypto", async (importOriginal) => {
  const crypto = await importOriginal<typeof import("node:crypto")>();
  return { ...crypto, randomBytes: vi.fn(crypto.randomBytes) };
});

describe("Carvd license keys", () => {
  afterEach(() => vi.restoreAllMocks());
  it("issues independent versioned keys with 130 random bits and a checksum", () => {
    const generator = new LicenseKeyGenerator();
    const keys = Array.from({ length: 50 }, () => generator.generate());
    expect(new Set(keys).size).toBe(50);
    for (const key of keys) {
      expect(/^CARVD1(?:-[0-9A-HJKMNP-TV-Z]{4}){7}$/.test(key)).toBe(true);
      expect(isGeneratedLicenseKey(key)).toBe(true);
      expect(isGeneratedLicenseKey(key.toLowerCase())).toBe(true);
    }
  });
  it("uses operating-system entropy even when Math.random is unavailable", () => {
    vi.spyOn(Math, "random").mockImplementation(() => {
      throw new Error("weak_entropy");
    });
    expect(isGeneratedLicenseKey(new LicenseKeyGenerator().generate())).toBe(
      true,
    );
  });
  it("fails closed with a constant error when the operating-system entropy source fails", () => {
    vi.mocked(randomBytes).mockImplementationOnce(() => {
      throw new Error("private source details");
    });
    expect(() => new LicenseKeyGenerator().generate()).toThrow(
      /^license_generation_unavailable$/,
    );
  });
  it("detects a substitution at every data or checksum position", () => {
    const key = new LicenseKeyGenerator().generate();
    for (let i = 7; i < key.length; i++) {
      if (key[i] === "-") continue;
      const changed =
        key.slice(0, i) + (key[i] === "2" ? "3" : "2") + key.slice(i + 1);
      expect(isGeneratedLicenseKey(changed)).toBe(false);
    }
  });
  it("accepts mixed case for Carvd keys through the normal lookup and preserves legacy key identity", () => {
    const key = new LicenseKeyGenerator().generate();
    const pepper = randomBytes(32).toString("hex");
    vi.stubEnv("LICENSE_KEY_HMAC_PEPPER", pepper);
    try {
      expect(
        new LicenseKeyService(new Configuration()).lookup(
          " \t" + key.toLowerCase() + "\n",
        ).generatedKeyHmac,
      ).toBe(licenseKeyHmac(key, pepper));
    } finally {
      vi.unstubAllEnvs();
    }
    expect(licenseKeyHmac("Carvd1-legacy", pepper)).not.toBe(
      licenseKeyHmac("CARVD1-LEGACY", pepper),
    );
  });
});
