import { expect } from "@playwright/test";
import { test } from "./checkout-site";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
test("returns from hosted Stripe in the same tab and observes webhook progress privately", async ({
  page,
  context,
  checkoutSite,
}) => {
  let reads = 0;
  const { origin, hostedURL: hosted, referralToken } = checkoutSite;
  await context.addCookies([
    {
      name: "carvd_referral",
      value: referralToken,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.route(hosted, (route) =>
    route.fulfill({
      contentType: "text/html",
      body:
        '<a href="' + origin + '/checkout/success">Return to Carvd Studio</a>',
    }),
  );
  await page.route("**/v1/checkout/status", async (route) => {
    expect(route.request().method()).toBe("GET");
    expect(route.request().headers()["idempotency-key"]).toBe(
      checkoutSite.sessions[0]?.attempt,
    );
    await route.fulfill({
      json: { status: ++reads === 1 ? "pending" : "fulfilled" },
    });
  });
  await page.goto(origin + "/pricing");
  await page
    .getByRole("button", { name: /buy license/i })
    .first()
    .click();
  await expect(page).toHaveURL(hosted);
  expect(checkoutSite.sessions).toHaveLength(1);
  expect(checkoutSite.sessions[0]).toMatchObject({
    body: { offering: "desktop-v1-perpetual" },
    cookie: expect.stringContaining("carvd_referral=" + referralToken),
    attempt: expect.stringMatching(/^[0-9a-f-]{36}$/),
  });
  await page.getByRole("link", { name: "Return to Carvd Studio" }).click();
  await expect(page.getByRole("status")).toContainText("Check your email");
  expect(context.pages()).toHaveLength(1);
  expect(
    await page
      .locator('script[src*="insights"], script[src*="posthog"]')
      .count(),
  ).toBe(0);
  for (const path of ["/checkout/success", "/checkout/cancel"]) {
    await page.goto(origin + path);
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
