import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
test("returns from hosted Stripe in the same tab and observes webhook progress privately", async ({
  page,
  context,
  baseURL,
}) => {
  let attempt = "",
    reads = 0;
  const hosted = "https://checkout.stripe.com/c/pay/fixture";
  await context.addCookies([
    {
      name: "carvd_referral",
      value: "opaque-fixture",
      url: baseURL!,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.route("**/v1/checkout/sessions", async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      offering: "desktop-v1-perpetual",
    });
    expect((await route.request().allHeaders()).cookie).toContain(
      "carvd_referral=opaque-fixture",
    );
    attempt = route.request().headers()["idempotency-key"]!;
    expect(attempt).toMatch(/^[0-9a-f-]{36}$/);
    await route.fulfill({ json: { url: hosted } });
  });
  await page.route(hosted, (route) =>
    route.fulfill({
      contentType: "text/html",
      body:
        '<a href="' + baseURL + '/checkout/success">Return to Carvd Studio</a>',
    }),
  );
  await page.route("**/v1/checkout/status", async (route) => {
    expect(route.request().method()).toBe("GET");
    expect(route.request().headers()["idempotency-key"]).toBe(attempt);
    await route.fulfill({
      json: { status: ++reads === 1 ? "pending" : "fulfilled" },
    });
  });
  await page.goto("/pricing");
  await page
    .getByRole("button", { name: /buy license/i })
    .first()
    .click();
  await expect(page).toHaveURL(hosted);
  await page.getByRole("link", { name: "Return to Carvd Studio" }).click();
  await expect(page.getByRole("status")).toContainText("Check your email");
  expect(context.pages()).toHaveLength(1);
  expect(
    await page
      .locator('script[src*="insights"], script[src*="posthog"]')
      .count(),
  ).toBe(0);
  for (const path of ["/checkout/success", "/checkout/cancel"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
    const violations = await page.evaluate(async () =>
      (
        await (
          window as unknown as {
            axe: { run(): Promise<{ violations: { id: string }[] }> };
          }
        ).axe.run()
      ).violations.map((v) => v.id),
    );
    expect(violations).toEqual([]);
  }
});
test("recovers a lost return page without offering a second payable checkout", async ({
  page,
}) => {
  const attempts = new Set<string>(),
    hosted = "https://checkout.stripe.com/c/pay/interrupted";
  await page.route("**/v1/checkout/sessions", async (route) => {
    const key = route.request().headers()["idempotency-key"]!;
    if (attempts.has(key))
      return route.fulfill({
        status: 409,
        headers: { "Carvd-Checkout-Action": "observe" },
        json: {},
      });
    attempts.add(key);
    await route.fulfill({ json: { url: hosted } });
  });
  await page.route(hosted, (route) =>
    route.fulfill({ body: "Hosted checkout fixture" }),
  );
  await page.route("**/v1/checkout/status", (route) => {
    expect(attempts.has(route.request().headers()["idempotency-key"]!)).toBe(
      true,
    );
    return route.fulfill({ json: { status: "fulfilled" } });
  });
  for (let i = 0; i < 2; i++) {
    await page.goto("/pricing");
    await page
      .getByRole("button", { name: /buy license/i })
      .first()
      .click();
    if (i === 0) {
      await expect(page).toHaveURL(hosted);
      await page.goto("/checkout/cancel");
      await expect(
        page.getByRole("heading", { name: "Checkout canceled" }),
      ).toBeVisible();
    }
  }
  await expect(page).toHaveURL(/\/checkout\/success$/);
  await expect(page.getByRole("status")).toContainText("Check your email");
  expect(attempts.size).toBe(1);
});
