import type { INestApplication } from "@nestjs/common";
import { createHmac } from "node:crypto";
import { sql } from "drizzle-orm";
import request from "supertest";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createApp } from "../main";
import { CommerceRepository } from "../database/commerce.repository";
import { integrationContext } from "../../test/integration/database-helper";
import {
  licenseResource,
  orderResource,
  orderItemResource,
  customerResource,
  mappings,
} from "../../test/fixtures/lemonsqueezy-admin";

const secret = "synthetic-webhook-secret";
const payload = (event_name = "license_key_created") => ({
  meta: { event_name, test_mode: true },
  data: licenseResource(),
});
const sign = (raw: string) =>
  createHmac("sha256", secret).update(raw).digest("hex");
describe("Lemon Squeezy HTTP protections", () => {
  let app: INestApplication;
  beforeAll(async () => {
    app = await createApp();
    await app.init();
  });
  beforeEach(() => {
    vi.stubEnv("CARVD_DEPLOYMENT_ENV", "test");
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("LEMONSQUEEZY_WEBHOOK_SECRET", secret);
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => app.close());
  const post = (raw: string, signature?: string) => {
    const req = request(app.getHttpServer())
      .post("/v1/webhooks/lemonsqueezy")
      .set("Content-Type", "application/json")
      .set("X-Request-Id", "webhook-test");
    if (signature !== undefined) req.set("X-Signature", signature);
    return req.send(raw);
  };
  it("rejects missing and invalid signatures before JSON parsing", async () => {
    for (const signature of [undefined, "invalid", sign("{}")]) {
      const response = await post("private-not-json", signature).expect(401);
      expect(response.body).toEqual({
        error: { code: "invalid_request", message: "Invalid request." },
        requestId: "webhook-test",
      });
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["x-request-id"]).toBe("webhook-test");
    }
  });
  it("rejects a missing raw body", async () => {
    await post("", sign("")).expect(400);
  });
  it("rejects changed bytes and signed malformed JSON", async () => {
    await post('{ "meta": {} }', sign('{"meta":{}}')).expect(401);
    await post("{", sign("{")).expect(400);
  });
  it("preserves charset rejection for raw webhook bodies", async () => {
    const raw = JSON.stringify({ meta: { event_name: "order_created" } });
    await request(app.getHttpServer())
      .post("/v1/webhooks/lemonsqueezy")
      .set("Content-Type", "application/json; charset=iso-8859-1")
      .set("X-Signature", sign(raw))
      .send(raw)
      .expect(415);
  });
  it("rejects oversized input before signature verification", async () => {
    const raw = "x".repeat(16 * 1024 + 1);
    await post(raw).expect(413);
    vi.stubEnv("LEMONSQUEEZY_WEBHOOK_SECRET", "");
    await post(raw, sign(raw)).expect(413);
  });
  it("bounds streamed bytes before signature or domain work without a content length", async () => {
    const req = request(app.getHttpServer())
      .post("/v1/webhooks/lemonsqueezy")
      .set("Content-Type", "application/json");
    req.write("x".repeat(16 * 1024));
    req.write("x");
    const response = await new Promise<{ status: number }>((resolve, reject) =>
      req.end((error, response) => (error ? reject(error) : resolve(response))),
    );
    expect(response.status).toBe(413);
  });
  it("ignores verified unsupported events without licensing configuration", async () => {
    const raw = JSON.stringify({ meta: { event_name: "order_created" } });
    expect((await post(raw, sign(raw)).expect(200)).body).toEqual({
      received: true,
    });
  });
  it("returns unavailable for missing hydration credentials without disclosing configuration", async () => {
    vi.stubEnv("LEGACY_TEST_MODE", "true");
    vi.stubEnv("LEMON_SQUEEZY_PRODUCT_MAPPINGS", JSON.stringify(mappings));
    vi.stubEnv("LEMON_SQUEEZY_API_KEY", "");
    const raw = JSON.stringify(payload());
    const response = await post(raw, sign(raw)).expect(503);
    expect(JSON.stringify(response.body)).not.toMatch(
      /LEMON_SQUEEZY_API_KEY|synthetic|SYNTHETIC/,
    );
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "signed webhook with Postgres",
  () => {
    let app: INestApplication;
    let context: Awaited<ReturnType<typeof integrationContext>>;
    let providerResources: Record<string, unknown>;
    beforeAll(async () => {
      context = await integrationContext();
      vi.stubEnv("DATABASE_URL", process.env.TEST_DATABASE_URL);
      vi.stubEnv("LEMONSQUEEZY_WEBHOOK_SECRET", secret);
      vi.stubEnv("LEMON_SQUEEZY_API_KEY", "synthetic-api-key");
      vi.stubEnv("LEGACY_TEST_MODE", "true");
      vi.stubEnv("CARVD_DEPLOYMENT_ENV", "test");
      vi.stubEnv("VERCEL_ENV", undefined);
      vi.stubEnv("LEMON_SQUEEZY_PRODUCT_MAPPINGS", JSON.stringify(mappings));
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: URL) => {
          return new globalThis.Response(
            JSON.stringify(providerResources[url.pathname]),
            {
              status: 200,
            },
          );
        }),
      );
      app = await createApp();
      await app.init();
    });
    beforeEach(async () => {
      providerResources = {
        "/v1/license-keys/501": { data: licenseResource() },
        "/v1/orders/401": { data: orderResource() },
        "/v1/order-items/601": { data: orderItemResource() },
        "/v1/customers/101": { data: customerResource() },
      };
      await context.reset();
    });
    afterAll(async () => {
      await app?.close();
      await context?.close();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });
    const deliver = (value: unknown) => {
      const raw = JSON.stringify(value);
      return request(app.getHttpServer())
        .post("/v1/webhooks/lemonsqueezy")
        .set("Content-Type", "application/json")
        .set("X-Signature", sign(raw))
        .send(raw);
    };
    it("atomically deduplicates create/update/refund and never stores sensitive provider data", async () => {
      const created = payload();
      const results = await Promise.all([deliver(created), deliver(created)]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      expect(
        (await context.db.execute(sql`select id from licenses`)).rowCount,
      ).toBe(1);
      expect(
        (await context.db.execute(sql`select id from provider_events`))
          .rowCount,
      ).toBe(1);
      const updated = payload("license_key_updated");
      updated.data.attributes.disabled = 1;
      updated.data.attributes.updated_at = "2026-02-01T00:00:00Z";
      providerResources["/v1/license-keys/501"] = { data: updated.data };
      await deliver(updated).expect(200);
      expect(
        (await context.db.execute(sql`select status from licenses`)).rows,
      ).toEqual([{ status: "disabled" }]);
      const refund = {
        meta: { event_name: "order_refunded", test_mode: true },
        data: {
          ...orderResource(),
          attributes: {
            ...orderResource().attributes,
            status: "refunded",
            refunded: true,
            refunded_at: "2026-02-01T00:00:00Z",
          },
        },
      };
      await deliver(refund).expect(200);
      await deliver(refund).expect(200);
      expect(
        (await context.db.execute(sql`select status from licenses`)).rows,
      ).toEqual([{ status: "revoked" }]);
      expect(
        (await context.db.execute(sql`select status from entitlements`)).rows,
      ).toEqual([{ status: "revoked" }]);
      expect(
        (await context.db.execute(sql`select status from purchases`)).rows,
      ).toEqual([{ status: "refunded" }]);
      expect(
        (await context.db.execute(sql`select id from provider_events`))
          .rowCount,
      ).toBe(3);
      const stored = await context.db.execute(
        sql`select row_to_json(c) as value from customers c union all select row_to_json(l) from licenses l union all select row_to_json(e) from provider_events e`,
      );
      expect(JSON.stringify(stored.rows)).not.toMatch(
        /synthetic@example|SYNTHETIC-Case-Key|synthetic-webhook|user_email|rawBody/,
      );
    });
    it("rolls back the event marker for an unknown refund so retry can succeed", async () => {
      const refund = {
        meta: { event_name: "order_refunded", test_mode: true },
        data: {
          ...orderResource(),
          attributes: {
            ...orderResource().attributes,
            status: "refunded",
            refunded: true,
            refunded_at: "2026-02-01T00:00:00Z",
          },
        },
      };
      const response = await deliver(refund).expect(503);
      expect(JSON.stringify(response.body)).not.toMatch(
        /synthetic|purchase_not_found|SYNTHETIC/,
      );
      expect(
        (await context.db.execute(sql`select id from provider_events`))
          .rowCount,
      ).toBe(0);
      await deliver(payload()).expect(200);
      await deliver(refund).expect(200);
    });
    it("rejects permanent key collisions without a retryable error or committed marker", async () => {
      await deliver(payload()).expect(200);
      const collision = payload();
      collision.data.id = "502";
      providerResources["/v1/license-keys/502"] = { data: collision.data };
      await deliver(collision).expect(400);
      expect(
        (await context.db.execute(sql`select id from provider_events`))
          .rowCount,
      ).toBe(1);
      expect(
        (await context.db.execute(sql`select id from licenses`)).rowCount,
      ).toBe(1);
    });
    it("acknowledges unsupported verified events without mutations", async () => {
      await deliver({
        meta: { event_name: "order_created" },
        data: orderResource(),
      }).expect(200);
      expect(
        (await context.db.execute(sql`select id from provider_events`))
          .rowCount,
      ).toBe(0);
      expect(
        (await context.db.execute(sql`select id from licenses`)).rowCount,
      ).toBe(0);
    });
    it("keeps a disabled license disabled when an older active event arrives last", async () => {
      const older = payload();
      const newer = payload("license_key_updated");
      Object.assign(newer.data.attributes, {
        status: "disabled",
        disabled: 1,
        updated_at: "2026-02-01T00:00:00Z",
      });
      providerResources["/v1/license-keys/501"] = { data: newer.data };
      await deliver(newer).expect(200);
      await deliver(older).expect(200);
      expect(
        (await context.db.execute(sql`select status from licenses`)).rows,
      ).toEqual([{ status: "disabled" }]);
      expect(
        (await context.db.execute(sql`select id from provider_events`))
          .rowCount,
      ).toBe(2);
    });
    it("keeps the newer disable when an older hydrated request persists last", async () => {
      const repository = app.get(CommerceRepository);
      const apply = repository.applyProviderEvent.bind(repository);
      let release!: () => void;
      let hydrated!: () => void;
      const ready = new Promise<void>((resolve) => {
        hydrated = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const barrier = vi
        .spyOn(repository, "applyProviderEvent")
        .mockImplementation(async (event) => {
          if (event.eventType === "license_key_created") {
            hydrated();
            await gate;
          }
          return apply(event);
        });
      const olderRequest = deliver(payload()).then((response) => response);
      try {
        try {
          await Promise.race([
            ready,
            olderRequest.then(() => {
              throw new Error(
                "Older request completed before hydration barrier",
              );
            }),
          ]);
          const newer = payload("license_key_updated");
          Object.assign(newer.data.attributes, {
            status: "disabled",
            disabled: 1,
            updated_at: "2026-02-01T00:00:00.000002Z",
          });
          providerResources["/v1/license-keys/501"] = { data: newer.data };
          await deliver(newer).expect(200);
        } finally {
          release();
        }
        expect((await olderRequest).status).toBe(200);
        expect(
          (await context.db.execute(sql`select status from licenses`)).rows,
        ).toEqual([{ status: "disabled" }]);
        expect(
          (
            await context.db.execute(
              sql`select id from provider_events where processed_at is not null`,
            )
          ).rowCount,
        ).toBe(2);
      } finally {
        release();
        barrier.mockRestore();
        await olderRequest.catch(() => undefined);
      }
    });
    it("keeps a full refund authoritative over an overlapping newer paid snapshot and denies fresh activation", async () => {
      await deliver(payload()).expect(200);
      const updated = payload("license_key_updated");
      updated.data.attributes.updated_at = "2026-02-01T00:00:00Z";
      providerResources["/v1/license-keys/501"] = { data: updated.data };
      const repository = app.get(CommerceRepository);
      const apply = repository.applyProviderEvent.bind(repository);
      let release!: () => void, hydrated!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const ready = new Promise<void>((resolve) => {
        hydrated = resolve;
      });
      const barrier = vi
        .spyOn(repository, "applyProviderEvent")
        .mockImplementation(async (event) => {
          if (event.eventType === "license_key_updated") {
            hydrated();
            await gate;
          }
          return apply(event);
        });
      const pending = deliver(updated).then((response) => response);
      try {
        try {
          await Promise.race([
            ready,
            pending.then(() => {
              throw new Error(
                "Paid request completed before hydration barrier",
              );
            }),
          ]);
          const refund = {
            meta: { event_name: "order_refunded", test_mode: true },
            data: {
              ...orderResource(),
              attributes: {
                ...orderResource().attributes,
                status: "refunded",
                refunded: true,
                refunded_at: "2026-03-01T00:00:00Z",
                updated_at: "2026-03-01T00:00:00Z",
              },
            },
          };
          await deliver(refund).expect(200);
        } finally {
          release();
        }
        expect((await pending).status).toBe(200);
        expect(
          (await context.db.execute(sql`select status from purchases`)).rows,
        ).toEqual([{ status: "refunded" }]);
        expect(
          (await context.db.execute(sql`select status from entitlements`)).rows,
        ).toEqual([{ status: "revoked" }]);
        expect(
          (await context.db.execute(sql`select status from licenses`)).rows,
        ).toEqual([{ status: "revoked" }]);
        const response = await request(app.getHttpServer())
          .post("/v1/licenses/activate")
          .send({
            licenseKey: "SYNTHETIC-Case-Key",
            installationId: "991e3058-70f6-4d37-81af-50ba9bff07cc",
            deviceName: "Fresh Device",
          })
          .expect(403);
        expect(response.body.error.code).toBe("license_revoked");
        expect(
          (
            await context.db.execute(
              sql`select id from provider_events where processed_at is not null`,
            )
          ).rowCount,
        ).toBe(3);
      } finally {
        release();
        barrier.mockRestore();
        await pending.catch(() => undefined);
      }
    });
    it("rehearses preview test-mode delivery with production runtime optimization", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("CARVD_DEPLOYMENT_ENV", "preview");
      vi.stubEnv("VERCEL_ENV", "preview");
      try {
        await deliver(payload()).expect(200);
        const live = payload("license_key_updated");
        live.meta.test_mode = false;
        await deliver(live).expect(400);
        expect(
          (await context.db.execute(sql`select id from provider_events`))
            .rowCount,
        ).toBe(1);
      } finally {
        vi.stubEnv("NODE_ENV", "test");
        vi.stubEnv("CARVD_DEPLOYMENT_ENV", "test");
        vi.stubEnv("VERCEL_ENV", undefined);
      }
    });
    it("rejects test mode at the production deployment boundary regardless of runtime mode", async () => {
      vi.stubEnv("CARVD_DEPLOYMENT_ENV", "production");
      try {
        await deliver(payload()).expect(400);
        expect(
          (await context.db.execute(sql`select id from provider_events`))
            .rowCount,
        ).toBe(0);
      } finally {
        vi.stubEnv("CARVD_DEPLOYMENT_ENV", "test");
      }
    });
    it.each([
      [undefined, undefined],
      ["private-invalid", undefined],
      ["preview", "production"],
    ])(
      "fails supported webhooks closed for missing/invalid/conflicting deployment boundaries",
      async (explicit, vercel) => {
        vi.stubEnv("CARVD_DEPLOYMENT_ENV", explicit);
        vi.stubEnv("VERCEL_ENV", vercel);
        try {
          const response = await deliver(payload()).expect(503);
          expect(JSON.stringify(response.body)).not.toMatch(
            /private-invalid|CARVD_DEPLOYMENT_ENV|VERCEL_ENV/,
          );
          expect(
            (await context.db.execute(sql`select id from provider_events`))
              .rowCount,
          ).toBe(0);
        } finally {
          vi.stubEnv("CARVD_DEPLOYMENT_ENV", "test");
          vi.stubEnv("VERCEL_ENV", undefined);
        }
      },
    );
    it("rejects a current provider identity mismatch before committing an event", async () => {
      providerResources["/v1/license-keys/501"] = {
        data: licenseResource("999"),
      };
      await deliver(payload()).expect(400);
      expect(
        (await context.db.execute(sql`select id from provider_events`))
          .rowCount,
      ).toBe(0);
      expect(
        (await context.db.execute(sql`select id from licenses`)).rowCount,
      ).toBe(0);
    });
    it("acknowledges a partial refund without revoking access or storing an event marker", async () => {
      await deliver(payload()).expect(200);
      const partial = {
        meta: { event_name: "order_refunded", test_mode: true },
        data: {
          ...orderResource(),
          attributes: {
            ...orderResource().attributes,
            status: "partial_refund",
            refunded: false,
            refunded_at: null,
            refunded_amount: 3300,
            refunded_amount_usd: 3300,
          },
        },
      };
      await deliver(partial).expect(200);
      expect(
        (await context.db.execute(sql`select status from licenses`)).rows,
      ).toEqual([{ status: "active" }]);
      expect(
        (await context.db.execute(sql`select status from entitlements`)).rows,
      ).toEqual([{ status: "active" }]);
      expect(
        (await context.db.execute(sql`select status from purchases`)).rows,
      ).toEqual([{ status: "paid" }]);
      expect(
        (await context.db.execute(sql`select id from provider_events`))
          .rowCount,
      ).toBe(1);
    });
    it("successfully disables a license after its order is partially refunded", async () => {
      await deliver(payload()).expect(200);
      providerResources["/v1/orders/401"] = {
        data: {
          ...orderResource(),
          attributes: {
            ...orderResource().attributes,
            status: "partial_refund",
            refunded: false,
            refunded_at: null,
            refunded_amount: 3300,
            refunded_amount_usd: 3300,
          },
        },
      };
      const updated = payload("license_key_updated");
      Object.assign(updated.data.attributes, {
        status: "disabled",
        disabled: 1,
        updated_at: "2026-02-01T00:00:00Z",
      });
      providerResources["/v1/license-keys/501"] = { data: updated.data };
      await deliver(updated).expect(200);
      expect(
        (await context.db.execute(sql`select status from licenses`)).rows,
      ).toEqual([{ status: "disabled" }]);
      expect(
        (await context.db.execute(sql`select status from entitlements`)).rows,
      ).toEqual([{ status: "active" }]);
      expect(
        (await context.db.execute(sql`select status from purchases`)).rows,
      ).toEqual([{ status: "paid" }]);
      expect(
        (await context.db.execute(sql`select id from provider_events`))
          .rowCount,
      ).toBe(2);
    });
    it("keeps signed test-mode rejections out of persistence and logs", async () => {
      const logs = [
        vi.spyOn(globalThis.console, "log"),
        vi.spyOn(globalThis.console, "warn"),
        vi.spyOn(globalThis.console, "error"),
      ];
      vi.stubEnv("LEGACY_TEST_MODE", "false");
      try {
        const response = await deliver(payload()).expect(400);
        expect(JSON.stringify(response.body)).not.toMatch(
          /synthetic@example|SYNTHETIC-Case-Key|synthetic-webhook|test_mode/,
        );
        expect(
          (await context.db.execute(sql`select id from provider_events`))
            .rowCount,
        ).toBe(0);
        expect(
          JSON.stringify(logs.flatMap((log) => log.mock.calls)),
        ).not.toMatch(/synthetic@example|SYNTHETIC-Case-Key|synthetic-webhook/);
      } finally {
        vi.stubEnv("LEGACY_TEST_MODE", "true");
        logs.forEach((log) => log.mockRestore());
      }
    });
  },
);
