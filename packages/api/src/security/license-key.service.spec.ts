import { afterEach, describe, expect, it, vi } from "vitest";
import { Configuration } from "../config/configuration";
import {
  LicenseKeyService,
  licenseKeyHmac,
  normalizeLicenseKey,
} from "./license-key.service";

afterEach(() => vi.unstubAllEnvs());

describe("license key identity", () => {
  it.each([
    [" \t\r\n\v\fAbC-def-123 \t\r\n\v\f", "AbC-def-123"],
    ["\u00a0AbC-def-123\u00a0", "\u00a0AbC-def-123\u00a0"],
    ["\ufeffAbC-def-123\ufeff", "\ufeffAbC-def-123\ufeff"],
    ["A b\tc\nd", "A b\tc\nd"],
    ["aBc-DeF", "aBc-DeF"],
    ["\x00abc\x00", "\x00abc\x00"],
  ])(
    "preserves exact key bytes except surrounding ASCII whitespace",
    (input, expected) => {
      expect(normalizeLicenseKey(input!)).toBe(expected);
    },
  );

  it("produces a deterministic HMAC-SHA-256 (RFC 4231 test vector)", () => {
    expect(licenseKeyHmac("Hi There", "\x0b".repeat(20))).toBe(
      "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
    );
  });

  it("normalizes before hashing and keeps case-distinct keys separate", () => {
    expect(licenseKeyHmac(" \tAbC-123\n", "fixture-pepper")).toBe(
      licenseKeyHmac("AbC-123", "fixture-pepper"),
    );
    expect(licenseKeyHmac("abc-123", "fixture-pepper")).not.toBe(
      licenseKeyHmac("AbC-123", "fixture-pepper"),
    );
    expect(licenseKeyHmac("AbC-123", "other-pepper")).not.toBe(
      licenseKeyHmac("AbC-123", "fixture-pepper"),
    );
  });

  it("uses the configured license pepper through the injectable provider", () => {
    vi.stubEnv("LICENSE_KEY_HMAC_PEPPER", "Jefe");
    const service = new LicenseKeyService(new Configuration());
    expect(service.licenseKeyHmac("what do ya want for nothing?")).toBe(
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    );
  });

  it.each([
    "",
    " \t\r\n",
    null,
    42,
    { key: "private-fixture-key-never-expose" },
  ])("rejects invalid keys with a stable redacted error", (input) => {
    try {
      normalizeLicenseKey(input as string);
      expect.fail("invalid key was accepted");
    } catch (error) {
      expect(error).toMatchObject({
        message: "invalid_license",
        code: "invalid_license",
      });
      expect(String(error)).not.toContain("private-fixture-key-never-expose");
    }
  });

  it("does not reveal the full key when the pepper is missing", () => {
    const key = "private-fixture-key-never-expose";
    expect(() => licenseKeyHmac(key, "")).toThrow("internal_error");
    try {
      licenseKeyHmac(key, "");
    } catch (error) {
      expect(String(error)).not.toContain(key);
    }
  });
});
