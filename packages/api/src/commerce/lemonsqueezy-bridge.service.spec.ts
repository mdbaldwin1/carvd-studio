import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Configuration } from "../config/configuration";
import { LemonSqueezySignatureService } from "./lemonsqueezy-signature.service";
import { LemonSqueezyBridgeService } from "./lemonsqueezy-bridge.service";
import {
  licenseResource,
  orderResource,
  orderItemResource,
  customerResource,
  mappings,
} from "../../test/fixtures/lemonsqueezy-admin";

export const webhook = (name = "license_key_created") => ({
  meta: { event_name: name, test_mode: true },
  data:
    name === "order_refunded"
      ? {
          ...orderResource(),
          attributes: {
            ...orderResource().attributes,
            status: "refunded",
            refunded: true,
            refunded_at: "2026-02-01T00:00:00Z",
          },
        }
      : licenseResource(),
});

describe("Lemon Squeezy signatures and translation", () => {
  let bridge: LemonSqueezyBridgeService;
  const pages = () => ({
    "/v1/license-keys/501": { data: licenseResource() },
    "/v1/orders/401": { data: orderResource() },
    "/v1/order-items/601": { data: orderItemResource() },
    "/v1/customers/101": { data: customerResource() },
  });
  let resources: Record<string, unknown>;
  beforeEach(() => {
    vi.stubEnv("CARVD_DEPLOYMENT_ENV", "test");
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("LEMONSQUEEZY_WEBHOOK_SECRET", "synthetic-webhook-secret");
    vi.stubEnv("LEMON_SQUEEZY_API_KEY", "synthetic-api-key");
    vi.stubEnv("LEGACY_TEST_MODE", "true");
    vi.stubEnv("LEMON_SQUEEZY_PRODUCT_MAPPINGS", JSON.stringify(mappings));
    resources = pages();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL) => {
        const value = resources[url.pathname];
        return new globalThis.Response(JSON.stringify(value), {
          status: value ? 200 : 404,
        });
      }),
    );
    bridge = new LemonSqueezyBridgeService(new Configuration());
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("authenticates exact bytes and rejects malformed signatures", () => {
    const service = new LemonSqueezySignatureService(new Configuration());
    const body = Buffer.from('{ "private": "value" }');
    const signature = createHmac("sha256", "synthetic-webhook-secret")
      .update(body)
      .digest("hex");
    expect(service.verify(body, signature)).toBe(true);
    expect(service.verify(Buffer.from('{"private":"value"}'), signature)).toBe(
      false,
    );
    for (const invalid of ["", "a", "g".repeat(64), signature + "00"])
      expect(service.verify(body, invalid)).toBe(false);
  });

  it.each(["license_key_created", "license_key_updated"])(
    "hydrates and translates %s without persisting provider payloads",
    async (name) => {
      const result = await bridge.translate({}, webhook(name));
      expect(result).toMatchObject({
        provider: "lemonsqueezy",
        eventType: name,
        resourceId: "501",
        payloadSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        mutation: {
          type: "upsert",
          manifest: {
            customers: [
              {
                id: "101",
                email: "synthetic@example.invalid",
                displayName: "Synthetic Buyer",
              },
            ],
            orders: [
              {
                id: "401",
                customerId: "101",
                productId: "201",
                variantId: "301",
                status: "paid",
                purchasedAt: "2026-01-01T00:00:00.000000Z",
                refundedAt: null,
              },
            ],
            licenses: [
              {
                id: "501",
                orderId: "401",
                key: "SYNTHETIC-Case-Key",
                status: "active",
                activationLimit: 2,
              },
            ],
            instances: [],
          },
        },
      });
      expect(result?.eventFingerprint).toBe(
        (await bridge.translate({}, webhook(name)))?.eventFingerprint,
      );
      const changed = webhook(name);
      changed.data.attributes.updated_at = "2026-02-01T00:00:00Z";
      expect((await bridge.translate({}, changed))?.eventFingerprint).not.toBe(
        result?.eventFingerprint,
      );
    },
  );
  it.each(["disabled", "expired"])(
    "preserves authoritative %s state",
    async (status) => {
      const value = webhook();
      value.data.attributes.status = status;
      resources["/v1/license-keys/501"] = { data: value.data };
      const result = await bridge.translate({}, value);
      expect(
        result?.mutation.type === "upsert" &&
          result.mutation.manifest.licenses[0]?.status,
      ).toBe(status === "expired" ? "revoked" : "disabled");
    },
  );
  it("translates a verified refund", async () => {
    expect(await bridge.translate({}, webhook("order_refunded"))).toMatchObject(
      {
        eventType: "order_refunded",
        resourceId: "401",
        mutation: {
          type: "refund",
          providerOrderId: "401",
          at: new Date("2026-02-01T00:00:00Z"),
        },
      },
    );
  });
  it("ignores unsupported types without configuration or hydration", async () => {
    vi.stubEnv("LEMON_SQUEEZY_API_KEY", "");
    vi.stubEnv("LEMON_SQUEEZY_PRODUCT_MAPPINGS", "");
    expect(
      await bridge.translate({}, { meta: { event_name: "order_created" } }),
    ).toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it.each([
    "association",
    "mapping",
    "webhook-mode",
    "customer-mode",
    "order-mode",
    "header",
    "missing",
    "future-expiry",
  ])("rejects %s before producing a mutation", async (fault) => {
    const value = webhook();
    if (fault === "association") value.data.attributes.customer_id = 999;
    if (fault === "mapping") vi.stubEnv("LEMON_SQUEEZY_PRODUCT_MAPPINGS", "[]");
    if (fault === "webhook-mode") value.meta.test_mode = false;
    if (fault === "customer-mode")
      resources["/v1/customers/101"] = {
        data: {
          ...customerResource(),
          attributes: { ...customerResource().attributes, test_mode: false },
        },
      };
    if (fault === "order-mode")
      resources["/v1/orders/401"] = {
        data: {
          ...orderResource(),
          attributes: { ...orderResource().attributes, test_mode: false },
        },
      };
    if (fault === "missing") delete resources["/v1/order-items/601"];
    if (fault === "future-expiry") {
      Object.assign(value.data.attributes, {
        expires_at: "2099-01-01T00:00:00Z",
      });
      resources["/v1/license-keys/501"] = { data: value.data };
    }
    await expect(
      bridge.translate(
        fault === "header" ? { "x-event-name": "order_refunded" } : {},
        value,
      ),
    ).rejects.toThrow();
  });
  it("refuses test events in production even with test configuration", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("CARVD_DEPLOYMENT_ENV", "production");
    await expect(bridge.translate({}, webhook())).rejects.toThrow();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("accepts live production objects and inherits mode only where the provider omits it", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CARVD_DEPLOYMENT_ENV", "production");
    vi.stubEnv("LEGACY_TEST_MODE", "false");
    const value = webhook();
    value.meta.test_mode = false;
    value.data.attributes.status = "inactive";
    resources["/v1/license-keys/501"] = { data: value.data };
    resources["/v1/orders/401"] = {
      data: {
        ...orderResource(),
        attributes: { ...orderResource().attributes, test_mode: false },
      },
    };
    resources["/v1/customers/101"] = {
      data: {
        ...customerResource(),
        attributes: { ...customerResource().attributes, test_mode: false },
      },
    };
    const result = await bridge.translate({}, value);
    expect(
      result?.mutation.type === "upsert" &&
        result.mutation.manifest.licenses[0]?.status,
    ).toBe("active");
    for (const [url, options] of vi.mocked(globalThis.fetch).mock.calls) {
      expect(String(url)).toMatch(
        /^https:\/\/api\.lemonsqueezy\.com\/v1\/(license-keys\/501|orders\/401|order-items\/601|customers\/101)$/,
      );
      expect(options).toMatchObject({
        method: "GET",
        redirect: "error",
        headers: { Authorization: "Bearer synthetic-api-key" },
      });
    }
  });
  it("rejects missing or path-shaped provider associations before hydration", async () => {
    for (const order_id of [
      undefined,
      "../../private",
      "https://evil.invalid/secret",
    ]) {
      const value = webhook();
      Object.assign(value.data.attributes, { order_id });
      await expect(bridge.translate({}, value)).rejects.toThrow();
    }
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("accepts test-mode preview under production runtime and rejects live mismatch", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CARVD_DEPLOYMENT_ENV", "preview");
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(await bridge.translate({}, webhook())).toMatchObject({
      mutation: { type: "upsert" },
    });
    const live = webhook();
    live.meta.test_mode = false;
    await expect(bridge.translate({}, live)).rejects.toThrow();
  });
  it("keeps unsupported events as no-config no-ops with invalid deployment settings", async () => {
    vi.stubEnv("CARVD_DEPLOYMENT_ENV", "private-invalid");
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("LEGACY_TEST_MODE", "");
    expect(
      await bridge.translate(
        {},
        { meta: { event_name: "subscription_created" } },
      ),
    ).toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("uses current provider key, limit and status while fingerprinting the delivered event", async () => {
    const delivered = webhook("license_key_updated");
    const first = await bridge.translate({}, delivered);
    resources["/v1/license-keys/501"] = {
      data: {
        ...licenseResource(),
        attributes: {
          ...licenseResource().attributes,
          key: "CURRENT-SYNTHETIC-KEY",
          activation_limit: 1,
          status: "disabled",
          disabled: 1,
          updated_at: "2026-02-01T00:00:00Z",
        },
      },
    };
    const current = await bridge.translate({}, delivered);
    expect(current?.eventFingerprint).toBe(first?.eventFingerprint);
    expect(current?.mutation).toMatchObject({
      type: "upsert",
      manifest: {
        licenses: [
          {
            key: "CURRENT-SYNTHETIC-KEY",
            activationLimit: 1,
            status: "disabled",
            sourceUpdatedAt: "2026-02-01T00:00:00Z",
          },
        ],
      },
    });
  });
  it.each(["id", "type", "relationship", "mode"])(
    "rejects a current license %s mismatch",
    async (fault) => {
      const current = licenseResource();
      if (fault === "id") current.id = "999";
      if (fault === "type") current.type = "orders";
      if (fault === "relationship") current.attributes.order_id = 999;
      if (fault === "mode")
        Object.assign(current.attributes, { test_mode: false });
      resources["/v1/license-keys/501"] = { data: current };
      await expect(bridge.translate({}, webhook())).rejects.toThrow();
    },
  );
  it("acknowledges partial refund events without a revocation mutation or hydration", async () => {
    vi.stubEnv("LEMON_SQUEEZY_API_KEY", "");
    const value = {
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
    expect(await bridge.translate({}, value)).toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("allows a license disable after a partial refund while preserving purchase authorization", async () => {
    resources["/v1/orders/401"] = {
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
    resources["/v1/license-keys/501"] = {
      data: {
        ...licenseResource(),
        attributes: {
          ...licenseResource().attributes,
          status: "disabled",
          disabled: 1,
        },
      },
    };
    const result = await bridge.translate({}, webhook("license_key_updated"));
    expect(result?.mutation).toMatchObject({
      type: "upsert",
      manifest: {
        orders: [{ status: "paid", refundedAt: null }],
        licenses: [{ status: "disabled" }],
      },
    });
  });
});
