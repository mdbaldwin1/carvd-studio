import type { INestApplication } from "@nestjs/common";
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
import { LicenseRepository } from "../database/license.repository";

const input = {
  licenseKey: "private-key-do-not-reflect",
  installationId: "991e3058-70f6-4d37-81af-50ba9bff07cc",
  deviceName: "Workbench",
};

describe("global HTTP protections", () => {
  let app: INestApplication;
  let domainCalls = 0;
  beforeAll(async () => {
    app = await createApp();
    const repository = app.get(LicenseRepository);
    vi.spyOn(repository, "activateAndIssueCertificate").mockImplementation(
      async () => {
        domainCalls++;
        throw new Error(
          "postgres://private-secret DATABASE_URL private-key-do-not-reflect",
        );
      },
    );
    vi.spyOn(repository, "deactivateInstallation").mockImplementation(
      async () => {
        domainCalls++;
        throw new Error("database unavailable");
      },
    );
    await app.init();
  });
  beforeEach(() => {
    domainCalls = 0;
    vi.stubEnv("LICENSE_KEY_HMAC_PEPPER", "synthetic-key-pepper");
    vi.stubEnv("DEVICE_ID_HMAC_PEPPER", "synthetic-device-pepper");
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await app?.close();
  });

  function assertError(
    response: { body: unknown; headers: Record<string, string> },
    code = "invalid_request",
  ) {
    expect(response.body).toEqual({
      error: { code, message: expect.any(String) },
      requestId: response.headers["x-request-id"],
    });
    expect(response.headers["x-request-id"]).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(JSON.stringify(response.body)).not.toMatch(
      /private|postgres|DATABASE_URL|stack|licenseKey|deviceName|installationId/,
    );
  }

  it("returns health without consulting configuration or the database", async () => {
    for (const variable of [
      "DATABASE_URL",
      "LICENSE_KEY_HMAC_PEPPER",
      "DEVICE_ID_HMAC_PEPPER",
      "LICENSE_SIGNING_PRIVATE_KEY",
      "LICENSE_SIGNING_KEY_ID",
      "LEMONSQUEEZY_WEBHOOK_SECRET",
    ])
      vi.stubEnv(variable, "");
    const response = await request(app.getHttpServer())
      .get("/v1/health")
      .expect(200);
    expect(response.body).toEqual({ status: "ok" });
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["x-request-id"]).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(domainCalls).toBe(0);
    assertError(await request(app.getHttpServer()).get("/health").expect(404));
  });

  it.each(["GET", "PUT", "DELETE"])(
    "rejects the unsupported %s license method",
    async (method) => {
      const agent = request(app.getHttpServer());
      const response = await (
        method === "GET"
          ? agent.get("/v1/licenses/activate")
          : method === "PUT"
            ? agent.put("/v1/licenses/activate").send({})
            : agent.delete("/v1/licenses/activate")
      ).expect(404);
      assertError(response);
      expect(domainCalls).toBe(0);
    },
  );

  it.each([
    "text/plain",
    "application/x-www-form-urlencoded",
    "application/octet-stream",
  ])("rejects %s before domain work", async (type) => {
    assertError(
      await request(app.getHttpServer())
        .post("/v1/licenses/activate")
        .set("Content-Type", type)
        .send(JSON.stringify(input))
        .expect(415),
    );
    expect(domainCalls).toBe(0);
  });

  it("rejects absent content type", async () => {
    assertError(
      await request(app.getHttpServer())
        .post("/v1/licenses/activate")
        .expect(415),
    );
    expect(domainCalls).toBe(0);
  });

  it.each([
    {},
    { ...input, installationId: "not-a-uuid" },
    { ...input, licenseKey: " \t " },
    { ...input, licenseKey: "x".repeat(513) },
    { ...input, unexpected: "private-data" },
    { ...input, deviceName: "a".repeat(129) },
    { ...input, deviceName: "  " },
    { ...input, deviceName: "Workbench\0Private" },
    { ...input, installationId: null },
    { ...input, client: { version: "2.0.0", platform: "darwin" } },
    { ...input, client: { version: "1.3.0", platform: "darwin", extra: true } },
    { ...input, client: null },
    { ...input, legacyInstanceId: null },
    { ...input, client: { version: "1.3.0" } },
    { ...input, legacyInstanceId: "x".repeat(257) },
    { ...input, legacyInstanceId: "legacy\0instance" },
  ])(
    "rejects missing, unknown, unbounded, or unsupported fields: %j",
    async (body) => {
      assertError(
        await request(app.getHttpServer())
          .post("/v1/licenses/activate")
          .send(body)
          .expect(400),
      );
      expect(domainCalls).toBe(0);
    },
  );

  it.each(["__proto__", "constructor"])(
    "rejects the reserved unknown field %s before transformation",
    async (field) => {
      const body =
        JSON.stringify(input).slice(0, -1) + `,"${field}":{"private":"value"}}`;
      assertError(
        await request(app.getHttpServer())
          .post("/v1/licenses/activate")
          .set("Content-Type", "application/json")
          .send(body)
          .expect(400),
      );
      expect(domainCalls).toBe(0);
    },
  );

  it.each(
    [
      "constructor",
      "__defineGetter__",
      "__defineSetter__",
      "hasOwnProperty",
      "__lookupGetter__",
      "__lookupSetter__",
      "isPrototypeOf",
      "propertyIsEnumerable",
      "toString",
      "valueOf",
      "toLocaleString",
    ].flatMap((field) => [
      { field, depth: "top-level" },
      { field, depth: "nested" },
    ]),
  )(
    "rejects the unknown Object.prototype function $field in $depth input",
    async ({ field, depth }) => {
      const body =
        depth === "top-level"
          ? { ...input, [field]: "private-value" }
          : {
              ...input,
              client: {
                version: "1.3.0",
                platform: "darwin",
                [field]: "private-value",
              },
            };
      const response = await request(app.getHttpServer())
        .post("/v1/licenses/activate")
        .send(body);
      expect(domainCalls).toBe(0);
      expect(response.status).toBe(400);
      assertError(response);
    },
  );

  it("redacts parser errors and rejects oversized JSON before domain work", async () => {
    assertError(
      await request(app.getHttpServer())
        .post("/v1/licenses/activate")
        .set("Content-Type", "application/json")
        .send('{"private-key-do-not-reflect":')
        .expect(400),
    );
    assertError(
      await request(app.getHttpServer())
        .post("/v1/licenses/activate")
        .set("Content-Type", "application/json")
        .send('{"private-key-do-not-reflect":"' + "x".repeat(20_000))
        .expect(413),
    );
    expect(domainCalls).toBe(0);
  });

  it("limits a chunked body before attempting to parse malformed JSON", async () => {
    const pending = request(app.getHttpServer())
      .post("/v1/licenses/activate")
      .set("Content-Type", "application/json")
      .set("Transfer-Encoding", "chunked");
    pending.write('{"private-key-do-not-reflect":"');
    pending.write("x".repeat(20_000));
    const response = await pending.expect(413);
    assertError(response);
    expect(domainCalls).toBe(0);
  });

  it.each([
    "application/json; charset=iso-8859-1",
    "application/json; charset=bogus",
  ])("rejects unsupported JSON charset %s", async (type) => {
    assertError(
      await request(app.getHttpServer())
        .post("/v1/licenses/activate")
        .set("Content-Type", type)
        .send("{}")
        .expect(415),
    );
    expect(domainCalls).toBe(0);
  });

  it.each(["activate", "validate", "deactivate"])(
    "rejects extra properties and missing identity on %s",
    async (route) => {
      assertError(
        await request(app.getHttpServer())
          .post(`/v1/licenses/${route}`)
          .send({ ...input, extra: true })
          .expect(400),
      );
      assertError(
        await request(app.getHttpServer())
          .post(`/v1/licenses/${route}`)
          .send({ licenseKey: input.licenseKey })
          .expect(400),
      );
    },
  );

  it.each([null, 42, " ", "contains\0nul", "x".repeat(257)])(
    "rejects invalid legacy deactivation identity: %j",
    async (legacyInstanceId) => {
      assertError(
        await request(app.getHttpServer())
          .post("/v1/licenses/deactivate")
          .send({
            licenseKey: input.licenseKey,
            installationId: input.installationId,
            legacyInstanceId,
          })
          .expect(400),
      );
    },
  );

  it("accepts bounded legacy deactivation identity at the request boundary", async () => {
    const response = await request(app.getHttpServer())
      .post("/v1/licenses/deactivate")
      .send({
        licenseKey: input.licenseKey,
        installationId: input.installationId,
        legacyInstanceId: "legacy-instance",
      })
      .expect(500);
    assertError(response, "internal_error");
    expect(domainCalls).toBe(1);
  });

  it("redacts unexpected domain errors and accepts valid 1.x client metadata", async () => {
    const response = await request(app.getHttpServer())
      .post("/v1/licenses/activate")
      .send({ ...input, client: { version: "1.3.0", platform: "darwin" } })
      .expect(500);
    assertError(response, "internal_error");
    expect(domainCalls).toBe(1);
  });

  it.each(["safe_request-123", "a".repeat(64)])(
    "accepts a bounded request id %s",
    async (id) => {
      const response = await request(app.getHttpServer())
        .get("/v1/health")
        .set("X-Request-ID", id)
        .expect(200);
      expect(response.headers["x-request-id"]).toBe(id);
    },
  );
  it.each(["a".repeat(65), "private<script>", "a,b", "has space"])(
    "replaces an invalid request id %s",
    async (id) => {
      const response = await request(app.getHttpServer())
        .get("/v1/health")
        .set("X-Request-ID", id)
        .expect(200);
      expect(response.headers["x-request-id"]).not.toBe(id);
      expect(response.headers["x-request-id"]).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    },
  );
});
