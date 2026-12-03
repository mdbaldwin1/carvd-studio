import { generateKeyPairSync, sign, verify } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Configuration } from "../config/configuration";
import type { LicenseCertificatePayload } from "../licensing/contracts/license.contracts";
import { verifyTestCertificate } from "../../test/helpers/certificate-verifier";
import { CertificateService } from "./certificate.service";

const payload: LicenseCertificatePayload = {
  version: 1,
  licenseId: "5853c3b6-68c5-4449-8b78-228e0f929e31",
  deviceSubject: "fixture-device-hash",
  entitlements: ["desktop_v1"],
  productScope: "carvd-studio:1.x",
  issuedAt: "2026-11-16T12:00:00.000Z",
};

const keyPair = generateKeyPairSync("ed25519");
const publicKeys = { "test-key-1": keyPair.publicKey };
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const signedFixture = (header: unknown, body: unknown): string => {
  const input = `${encode(header)}.${encode(body)}`;
  return `${input}.${sign(null, Buffer.from(input), keyPair.privateKey).toString("base64url")}`;
};

beforeEach(() => {
  vi.stubEnv("LICENSE_SIGNING_KEY_ID", "test-key-1");
  vi.stubEnv(
    "LICENSE_SIGNING_PRIVATE_KEY",
    keyPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  );
});
afterEach(() => vi.unstubAllEnvs());

describe("compact Ed25519 license certificates", () => {
  it("signs a v1 payload using the configured kid and verifies with the independent public key", () => {
    const service = new CertificateService(new Configuration());
    const certificate = service.signCertificate(payload);
    const [header, body, signature] = certificate.split(".") as [
      string,
      string,
      string,
    ];
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({
      alg: "EdDSA",
      typ: "carvd-license",
      kid: "test-key-1",
    });
    expect(JSON.parse(Buffer.from(body, "base64url").toString())).toEqual(
      payload,
    );
    expect(
      verify(
        null,
        Buffer.from(`${header}.${body}`),
        keyPair.publicKey,
        Buffer.from(signature, "base64url"),
      ),
    ).toBe(true);
    expect(
      verifyTestCertificate(certificate, publicKeys, "fixture-device-hash"),
    ).toEqual(payload);
  });

  it("selects the current signing key lazily", () => {
    const service = new CertificateService(new Configuration());
    const rotated = generateKeyPairSync("ed25519");
    vi.stubEnv("LICENSE_SIGNING_KEY_ID", "test-key-2");
    vi.stubEnv(
      "LICENSE_SIGNING_PRIVATE_KEY",
      rotated.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    );
    const certificate = service.signCertificate(payload);
    expect(
      verifyTestCertificate(
        certificate,
        { "test-key-2": rotated.publicKey },
        payload.deviceSubject,
      ),
    ).toEqual(payload);
  });

  it("rejects an unsupported payload version during signing", () => {
    expect(() =>
      new CertificateService(new Configuration()).signCertificate({
        ...payload,
        version: 2,
      } as unknown as LicenseCertificatePayload),
    ).toThrow("invalid_certificate");
  });

  it("redacts invalid private key parsing failures", () => {
    vi.stubEnv("LICENSE_SIGNING_PRIVATE_KEY", "private-fixture-never-expose");
    expect(() =>
      new CertificateService(new Configuration()).signCertificate(payload),
    ).toThrow("internal_error");
    try {
      new CertificateService(new Configuration()).signCertificate(payload);
    } catch (error) {
      expect(error).toMatchObject({
        code: "internal_error",
        message: "internal_error",
      });
      expect(String(error)).not.toContain("private-fixture-never-expose");
    }
  });

  it.each([
    [{ alg: "none", typ: "carvd-license", kid: "test-key-1" }, payload],
    [{ alg: "EdDSA", typ: "JWT", kid: "test-key-1" }, payload],
    [
      { alg: "EdDSA", typ: "carvd-license", kid: "test-key-1" },
      { ...payload, version: 2 },
    ],
  ])("rejects signed certificates outside the v1 contract", (header, body) => {
    expect(() =>
      verifyTestCertificate(
        signedFixture(header, body),
        publicKeys,
        payload.deviceSubject,
      ),
    ).toThrow("invalid_certificate");
  });

  it("rejects an altered payload", () => {
    const certificate = new CertificateService(
      new Configuration(),
    ).signCertificate(payload);
    const [header, , signature] = certificate.split(".");
    expect(() =>
      verifyTestCertificate(
        `${header}.${encode({ ...payload, licenseId: "altered" })}.${signature}`,
        publicKeys,
        payload.deviceSubject,
      ),
    ).toThrow("invalid_certificate");
  });

  it("rejects an altered signature", () => {
    const certificate = new CertificateService(
      new Configuration(),
    ).signCertificate(payload);
    const [header, body, signature] = certificate.split(".") as [
      string,
      string,
      string,
    ];
    const bytes = Buffer.from(signature, "base64url");
    bytes[0] = bytes[0]! ^ 1;
    expect(() =>
      verifyTestCertificate(
        `${header}.${body}.${bytes.toString("base64url")}`,
        publicKeys,
        payload.deviceSubject,
      ),
    ).toThrow("invalid_certificate");
  });

  it("rejects an unknown kid with only its stable error code", () => {
    const certificate = signedFixture(
      { alg: "EdDSA", typ: "carvd-license", kid: "unknown-fixture-key" },
      payload,
    );
    expect(() =>
      verifyTestCertificate(certificate, publicKeys, payload.deviceSubject),
    ).toThrow("unknown_signing_key");
  });

  it("rejects another device with only its stable error code", () => {
    const certificate = new CertificateService(
      new Configuration(),
    ).signCertificate(payload);
    expect(() =>
      verifyTestCertificate(certificate, publicKeys, "another-device"),
    ).toThrow("device_mismatch");
  });

  it.each([
    "",
    "a.b",
    "a.b.c.d",
    "=.e30.AA",
    "%%.e30.AA",
    "e30=.e30.AA",
    "e30.e30.AA",
    "bm90LWpzb24.e30.AA",
  ])(
    "rejects malformed compact encoding with a stable redacted error",
    (certificate) => {
      try {
        verifyTestCertificate(certificate, publicKeys, payload.deviceSubject);
        expect.fail("malformed certificate accepted");
      } catch (error) {
        expect(error).toMatchObject({
          code: "invalid_certificate",
          message: "invalid_certificate",
        });
      }
    },
  );
});
