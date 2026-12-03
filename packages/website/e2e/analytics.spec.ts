import { expect, test } from "@playwright/test";
import { gunzipSync } from "node:zlib";

test.use({
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36",
});

type CapturedEvent = { event: string; properties: Record<string, unknown> };

function decodedPayload(payload: Buffer): string {
  if (payload[0] === 0x1f && payload[1] === 0x8b) payload = gunzipSync(payload);
  const body = payload.toString("utf8");
  const encoded = new URLSearchParams(body).get("data");
  return encoded ? Buffer.from(encoded, "base64").toString("utf8") : body;
}

function capturedEvents(payloads: Buffer[]): CapturedEvent[] {
  return payloads.flatMap((payload) => {
    const decoded = decodedPayload(payload);
    try {
      const parsed = JSON.parse(decoded) as
        | CapturedEvent
        | { batch?: CapturedEvent[] };
      return "batch" in parsed && Array.isArray(parsed.batch)
        ? parsed.batch
        : "event" in parsed
          ? [parsed]
          : [];
    } catch {
      return [];
    }
  });
}

test.describe("explicit website analytics", () => {
  test.skip(
    ({ browserName }) => browserName !== "chromium",
    "Network payload contract is browser-independent",
  );
  test.beforeEach(async ({ page }) => {
    // PostHog intentionally drops navigator.webdriver traffic as bot activity.
    // This suite validates the production browser path, so present a normal browser signal.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "webdriver", {
        configurable: true,
        get: () => false,
      });
      Object.defineProperty(navigator, "userAgentData", {
        configurable: true,
        get: () => ({
          brands: [{ brand: "Google Chrome", version: "147" }],
          mobile: false,
          platform: "macOS",
        }),
      });
    });
  });

  test("records route, download, and checkout events with catalog properties", async ({
    page,
    context,
  }) => {
    const payloads: Buffer[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST")
        payloads.push(request.postDataBuffer() ?? Buffer.alloc(0));
    });
    await page.route("**/*", async (route) => {
      const request = route.request();
      if (request.url().endsWith("/v1/checkout/sessions"))
        return route.fulfill({
          json: { url: "https://checkout.stripe.com/c/pay/fixture" },
        });
      if (
        request.method() === "POST" &&
        request.url().startsWith("http://localhost:4173/")
      ) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: request.url().includes("/flags/")
            ? JSON.stringify({ featureFlags: {}, featureFlagPayloads: {} })
            : "{}",
        });
        return;
      }
      await route.continue();
    });
    await context.route("https://github.com/**", (route) => route.abort());
    await context.route("https://checkout.stripe.com/**", (route) =>
      route.fulfill({ status: 200, body: "checkout" }),
    );

    const marker = "private-query-marker";
    await page.goto(
      "/?utm_source=" + marker + "&order=" + marker + "#" + marker,
    );
    expect(await page.evaluate(() => navigator.webdriver)).toBe(false);
    await page
      .getByLabel("Main navigation")
      .getByRole("link", { name: "Features" })
      .click();
    await expect(page).toHaveURL("/features");
    await expect
      .poll(
        () =>
          capturedEvents(payloads).some(
            ({ event, properties }) =>
              event === "$pageview" &&
              String(properties.$current_url).endsWith("/features"),
          ),
        { timeout: 15_000 },
      )
      .toBe(true);
    await page.goto("/");
    await page
      .locator("#download a")
      .filter({ hasText: "Apple Silicon" })
      .click();
    await expect
      .poll(
        () =>
          capturedEvents(payloads).some(
            ({ event }) => event === "download_clicked",
          ),
        { timeout: 15_000 },
      )
      .toBe(true);
    await page.goto("/pricing");
    await page
      .getByRole("button", { name: /buy license/i })
      .first()
      .click();
    await expect(page).toHaveURL("https://checkout.stripe.com/c/pay/fixture");

    await expect
      .poll(
        () =>
          capturedEvents(payloads).some(
            ({ event }) => event === "checkout_started",
          ),
        { timeout: 15_000 },
      )
      .toBe(true);
    const events = capturedEvents(payloads);
    const pageview = events.find(
      ({ event, properties }) =>
        event === "$pageview" &&
        String(properties.$current_url).endsWith("/features"),
    );
    // Inspect every decoded POST, including non-event SDK requests.
    expect(
      payloads.every((payload) => !decodedPayload(payload).includes(marker)),
    ).toBe(true);
    expect(
      events.some(
        ({ properties }) =>
          properties.$current_url === "http://localhost:4173/",
      ),
    ).toBe(true);
    expect(pageview).toBeDefined();
    expect(new URL(String(pageview?.properties.$current_url)).pathname).toBe(
      "/features",
    );
    const download = events.find(({ event }) => event === "download_clicked");
    expect({
      platform: download?.properties.platform,
      location: download?.properties.location,
    }).toEqual({ platform: "macos-arm64", location: "home-hero-card" });
    const checkout = events.find(({ event }) => event === "checkout_started");
    expect({
      product: checkout?.properties.product,
      location: checkout?.properties.location,
    }).toEqual({ product: "desktop_license", location: "pricing-card" });
  });

  test("aborted analytics delivery never blocks normal navigation", async ({
    page,
  }) => {
    await page.route("**/*", (route) =>
      route.request().method() === "POST" &&
      route.request().url().includes("/e/")
        ? route.abort()
        : route.continue(),
    );
    await page.goto("/");
    await page
      .getByLabel("Main navigation")
      .getByRole("link", { name: "Features" })
      .click();
    await expect(page).toHaveURL("/features");
    await expect(
      page.getByRole("heading", { name: /every tool you need/i }),
    ).toBeVisible();
  });
});
