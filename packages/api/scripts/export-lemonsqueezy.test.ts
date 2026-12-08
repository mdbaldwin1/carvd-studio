import { describe, expect, it } from "vitest";
import {
  exportLemonSqueezyManifest,
  HttpLemonSqueezyAdminClient,
  runExport,
} from "./export-lemonsqueezy";
import { mappings, sourcePages } from "../test/fixtures/lemonsqueezy-admin";

function client(pages = sourcePages()) {
  const paths: string[] = [];
  return {
    mappings,
    testMode: true,
    paths,
    async get(path: string) {
      paths.push(path);
      if (!(path in pages)) throw new Error("unexpected source request");
      return pages[path];
    },
  };
}
describe("Lemon Squeezy extraction", () => {
  it("preserves access for documented partial_refund history and marks a complete scoped export", async () => {
    const pages = sourcePages();
    const order = (
      pages["/v1/orders/401"] as {
        data: { attributes: Record<string, unknown> };
      }
    ).data.attributes;
    Object.assign(order, {
      status: "partial_refund",
      refunded: false,
      refunded_at: "2026-02-01T00:00:00Z",
    });
    const result = await exportLemonSqueezyManifest(client(pages));
    expect(result.orders[0]).toMatchObject({
      status: "paid",
      refundedAt: null,
    });
    expect(result.licenses[0]!.status).toBe("active");
    expect(result).toMatchObject({
      instanceSnapshot: {
        source: "provider-export",
        completeLicenseIds: ["501", "502"],
        capturedAt: expect.any(String),
      },
    });
  });
  it("keeps full-refund history revoked", async () => {
    const pages = sourcePages();
    Object.assign(
      (
        pages["/v1/orders/401"] as {
          data: { attributes: Record<string, unknown> };
        }
      ).data.attributes,
      {
        status: "refunded",
        refunded: true,
        refunded_at: "2026-02-01T00:00:00Z",
      },
    );
    expect(
      (await exportLemonSqueezyManifest(client(pages))).orders[0],
    ).toMatchObject({ status: "refunded", refundedAt: "2026-02-01T00:00:00Z" });
  });
  it.each([
    new TypeError("private transport details"),
    new TypeError("fetch failed", { cause: new Error("unexpected redirect") }),
  ])("does not retry permanent fetch failures", async (failure) => {
    let attempts = 0;
    const http = new HttpLemonSqueezyAdminClient(
      "synthetic-token",
      mappings,
      true,
      async () => {
        attempts++;
        throw failure;
      },
      async () => {},
    );
    await expect(http.get("/v1/license-keys")).rejects.toThrow(
      "lemonsqueezy_request_failed",
    );
    expect(attempts).toBe(1);
  });
  it("exports the authoritative license update version at provider precision", async () => {
    const pages = sourcePages();
    (
      pages["/v1/license-keys"] as {
        data: { attributes: { updated_at: string } }[];
      }
    ).data[0]!.attributes.updated_at = "2026-02-01T00:00:00.123456Z";
    expect(
      (await exportLemonSqueezyManifest(client(pages))).licenses[0],
    ).toMatchObject({ sourceUpdatedAt: "2026-02-01T00:00:00.123456Z" });
  });
  it.each([true, false])(
    "inherits mode %s for the documented order-item shape without test_mode",
    async (testMode) => {
      const pages = sourcePages();
      for (const path of ["/v1/orders/401", "/v1/customers/101"]) {
        (
          pages[path] as { data: { attributes: Record<string, unknown> } }
        ).data.attributes.test_mode = testMode;
      }
      const source = client(pages);
      source.testMode = testMode;
      const result = await exportLemonSqueezyManifest(source);
      expect(result.testMode).toBe(testMode);
      expect(result.licenses.map((row) => row.id)).toEqual(["501", "502"]);
    },
  );
  it.each([true, false])(
    "accepts only a matching optional order-item mode %s",
    async (supplied) => {
      const pages = sourcePages();
      (
        pages["/v1/order-items/601"] as {
          data: { attributes: Record<string, unknown> };
        }
      ).data.attributes.test_mode = supplied;
      const result = exportLemonSqueezyManifest(client(pages));
      if (supplied) expect((await result).licenses).toHaveLength(2);
      else await expect(result).rejects.toThrow("lemonsqueezy_source_invalid");
    },
  );
  it("paginates keys and instances, follows authoritative relations, preserves keys and legacy UUID", async () => {
    const source = client();
    const result = await exportLemonSqueezyManifest(source);
    expect(result.licenses.map((row) => row.key)).toEqual([
      "SYNTHETIC-Case-Key",
      "synthetic-case-key",
    ]);
    expect(result.customers).toEqual([
      {
        id: "101",
        email: "synthetic@example.invalid",
        displayName: "Synthetic Buyer",
      },
    ]);
    expect(result.orders[0]).toMatchObject({
      id: "401",
      customerId: "101",
      productId: "201",
      variantId: "301",
    });
    expect(result.instances[0]).toMatchObject({
      id: "00000000-0000-4000-8000-000000000701",
      licenseId: "501",
    });
    expect(source.paths).toEqual(
      expect.arrayContaining([
        "/v1/license-keys?page[number]=2",
        "/v1/license-key-instances?page[number]=2",
        "/v1/orders/401",
        "/v1/customers/101",
        "/v1/order-items/601",
      ]),
    );
  });
  it.each(["disabled", "expired"])(
    "imports %s keys without granting active access",
    async (status) => {
      const pages = sourcePages();
      const page = pages["/v1/license-keys"] as {
        data: { attributes: { status: string } }[];
      };
      page.data[0]!.attributes.status = status;
      expect(
        (await exportLemonSqueezyManifest(client(pages))).licenses[0]!.status,
      ).toBe(status === "disabled" ? "disabled" : "revoked");
    },
  );
  it.each(["mode", "counts", "mapping", "relationship", "pagination"])(
    "aborts unsafe %s source",
    async (fault) => {
      const pages = sourcePages();
      const attributes = (path: string) =>
        (pages[path] as { data: { attributes: Record<string, unknown> } }).data
          .attributes;
      if (fault === "mode") attributes("/v1/customers/101").test_mode = false;
      if (fault === "counts")
        (
          pages["/v1/license-keys"] as {
            data: { attributes: Record<string, unknown> }[];
          }
        ).data[0]!.attributes.instances_count = 2;
      if (fault === "mapping")
        attributes("/v1/order-items/601").variant_id = 999;
      if (fault === "relationship")
        attributes("/v1/orders/401").customer_id = 999;
      if (fault === "pagination")
        (pages["/v1/license-keys"] as { links: { next: string } }).links.next =
          "https://evil.invalid/token";
      await expect(exportLemonSqueezyManifest(client(pages))).rejects.toThrow(
        "lemonsqueezy_source_invalid",
      );
    },
  );
  it("retries only safe transient GET failures and bounds retry count", async () => {
    let attempts = 0;
    const pauses: number[] = [];
    const http = new HttpLemonSqueezyAdminClient(
      "synthetic-token",
      mappings,
      true,
      async (_url, options) => {
        expect(options?.headers).toMatchObject({
          Authorization: "Bearer synthetic-token",
        });
        attempts++;
        return new globalThis.Response(
          attempts < 3 ? "private-body" : JSON.stringify({ data: [] }),
          { status: attempts < 3 ? 503 : 200 },
        );
      },
      async (ms) => {
        pauses.push(ms);
      },
    );
    expect(await http.get("/v1/license-keys")).toEqual({ data: [] });
    expect(attempts).toBe(3);
    expect(pauses).toEqual([250, 500]);
  });
  it("rejects pagination metadata that promises omitted records", async () => {
    const pages = sourcePages();
    (
      pages["/v1/license-keys"] as { links: { next: string | null } }
    ).links.next = null;
    await expect(exportLemonSqueezyManifest(client(pages))).rejects.toThrow(
      "lemonsqueezy_source_invalid",
    );
  });
  it("rejects duplicate provider instance record IDs even when identifiers differ", async () => {
    const pages = sourcePages();
    (
      pages["/v1/license-key-instances?page[number]=2"] as {
        data: { id: string }[];
      }
    ).data[0]!.id = "701";
    await expect(exportLemonSqueezyManifest(client(pages))).rejects.toThrow(
      "lemonsqueezy_source_invalid",
    );
  });
  it.each(["transient", "permanent"])(
    "bounds %s transport failures without exposing their messages",
    async (kind) => {
      let attempts = 0;
      const http = new HttpLemonSqueezyAdminClient(
        "synthetic-token",
        mappings,
        true,
        async () => {
          attempts++;
          throw kind === "transient"
            ? new TypeError("synthetic-token", {
                cause: Object.assign(new Error("private network details"), {
                  code: "ECONNRESET",
                }),
              })
            : new Error("synthetic-token");
        },
        async () => {},
      );
      await expect(http.get("/v1/license-keys")).rejects.toThrow(
        "lemonsqueezy_request_failed",
      );
      expect(attempts).toBe(kind === "transient" ? 3 : 1);
    },
  );
  it("does not send credentials to off-origin URLs or redirects", async () => {
    let requests = 0;
    const http = new HttpLemonSqueezyAdminClient(
      "synthetic-token",
      mappings,
      true,
      async (_url, options) => {
        requests++;
        expect(options?.redirect).toBe("error");
        return new globalThis.Response(null, {
          status: 302,
          headers: { location: "https://evil.invalid" },
        });
      },
      async () => {},
    );
    await expect(
      http.get("https://evil.invalid/v1/license-keys"),
    ).rejects.toThrow("lemonsqueezy_source_invalid");
    expect(requests).toBe(0);
    await expect(http.get("/v1/license-keys")).rejects.toThrow(
      "lemonsqueezy_request_failed",
    );
    expect(requests).toBe(1);
  });
  it.each([401, 422, 429, 503])(
    "redacts and bounds HTTP %s failures",
    async (status) => {
      let attempts = 0;
      const http = new HttpLemonSqueezyAdminClient(
        "synthetic-token",
        mappings,
        true,
        async () => {
          attempts++;
          return new globalThis.Response("secret-email@example.invalid", {
            status,
          });
        },
        async () => {},
      );
      await expect(http.get("/v1/license-keys")).rejects.toThrow(
        "lemonsqueezy_request_failed",
      );
      expect(attempts).toBe(status === 429 || status === 503 ? 3 : 1);
    },
  );
  it("writes one normalized JSON manifest to stdout, with no token or diagnostics", async () => {
    const out: string[] = [],
      err: string[] = [];
    const pages = sourcePages();
    const status = await runExport(
      [],
      {
        LEMON_SQUEEZY_API_KEY: "synthetic-token",
        LEGACY_TEST_MODE: "true",
        LEMON_SQUEEZY_PRODUCT_MAPPINGS: JSON.stringify(mappings),
      },
      { stdout: (s) => out.push(s), stderr: (s) => err.push(s) },
      async (url) => {
        const parsed = new URL(String(url));
        return globalThis.Response.json(
          pages[parsed.pathname + decodeURIComponent(parsed.search)],
        );
      },
    );
    expect(status).toBe(0);
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0]!).licenses).toHaveLength(2);
    expect(out[0]).not.toContain("synthetic-token");
    expect(err).toEqual([]);
  });
  it("rejects command line secrets and malformed source without echoing them", async () => {
    const out: string[] = [],
      err: string[] = [];
    expect(
      await runExport(
        ["--api-key", "synthetic-token"],
        {},
        { stdout: (s) => out.push(s), stderr: (s) => err.push(s) },
      ),
    ).toBe(1);
    expect(out).toEqual([]);
    expect(err.join("")).not.toContain("synthetic-token");
  });
});
