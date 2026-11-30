import { expect, test, type Page } from "@playwright/test";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const member = "00000000-0000-4000-8000-000000000001";
const batch = "00000000-0000-4000-8000-000000000002";
const entry = "00000000-0000-4000-8000-000000000003";
const program = {
  agreementVersion: "1",
  agreement: "Earn the agreed commission on eligible purchases.",
  disclosure: "Disclose compensated recommendations.",
  holdDays: 30,
  rateBps: 3000,
  attributionWindowDays: 30,
  referralCode: "fixture-code",
  complimentaryLicenseId: null,
};
const session = (role: string) => ({
  user: { id: member, emailVerified: true, suspended: false, role },
  session: { id: "session", userId: member },
});
async function privateScreen(page: Page) {
  await expect(
    page.locator('script[src*="insights"],script[src*="posthog"]'),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const issues = await page.evaluate(async () =>
    (
      await (
        window as unknown as {
          axe: { run(): Promise<{ violations: { id: string }[] }> };
        }
      ).axe.run()
    ).violations.map((v) => v.id),
  );
  expect(issues).toEqual([]);
}
test("claims an invitation, opens a referral and carries only the HttpOnly cookie to checkout", async ({
  page,
  baseURL,
}) => {
  let role = "customer",
    exchanges = 0;
  const claim = "one-use-private-fixture",
    token = "opaque-browser-fixture";
  await page.route("**/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/get-session"))
      return route.fulfill({ json: session(role) });
    if (path.endsWith("/invitation"))
      return route.fulfill({
        json: {
          invitation:
            role === "customer"
              ? {
                  id: member,
                  version: "1",
                  agreement: program.agreement,
                  disclosure: program.disclosure,
                  claimToken: claim,
                }
              : null,
        },
      });
    if (path.endsWith("/claim")) {
      expect(route.request().postDataJSON()).toEqual({
        invitationId: member,
        agreementVersion: "1",
        claimToken: claim,
        accept: true,
      });
      role = "affiliate";
      return route.fulfill({ json: { affiliateId: member } });
    }
    if (path.endsWith("/program")) return route.fulfill({ json: program });
    if (path.endsWith("/exchange")) {
      exchanges++;
      expect(route.request().postDataJSON()).toEqual({
        code: program.referralCode,
      });
      return route.fulfill({
        headers: {
          "set-cookie":
            "carvd_referral=" + token + "; Path=/; HttpOnly; SameSite=Lax",
        },
        json: { accepted: true },
      });
    }
    if (path.endsWith("/checkout/sessions")) {
      expect((await route.request().allHeaders()).cookie).toContain(token);
      expect(route.request().postDataJSON()).toEqual({
        offering: "desktop-v1-perpetual",
      });
      return route.fulfill({
        json: { url: "https://checkout.stripe.com/c/pay/affiliate-fixture" },
      });
    }
    return route.fulfill({ status: 404 });
  });
  await page.route("https://checkout.stripe.com/**", (r) =>
    r.fulfill({ body: "Hosted checkout fixture" }),
  );
  await page.goto("/sign-in");
  const accept = page.getByRole("button", { name: "Accept agreement" });
  await expect(accept).toBeDisabled();
  await privateScreen(page);
  await page.getByRole("checkbox", { name: /version 1/i }).check();
  await accept.click();
  const link = page.getByRole("link", { name: /pricing#ref=/ });
  await expect(link).toBeVisible();
  await privateScreen(page);
  const metrics: string[] = [];
  page.on("request", (r) => {
    if (/insights|posthog|\/i\/v0\/e\//.test(r.url())) metrics.push(r.url());
  });
  await link.click();
  await expect(
    page.getByRole("button", { name: /buy license/i }).first(),
  ).toBeVisible();
  await expect(page).toHaveURL(baseURL + "/pricing");
  const exposed = await page.evaluate(() =>
    JSON.stringify([
      document.cookie,
      localStorage,
      sessionStorage,
      location.href,
      history.state,
    ]),
  );
  for (const secret of [program.referralCode, token, claim])
    expect(exposed).not.toContain(secret);
  expect(metrics).toEqual([]);
  expect(exchanges).toBe(1);
  await page
    .getByRole("button", { name: /buy license/i })
    .first()
    .click();
  await expect(page).toHaveURL(
    "https://checkout.stripe.com/c/pay/affiliate-fixture",
  );
});
test("refreshes reconciliation, reserves an exact batch and records its external payment after a balance change", async ({
  page,
}) => {
  let pending = true,
    reserved = false,
    recorded = false;
  await page.route("**/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/get-session"))
      return route.fulfill({ json: session("admin") });
    if (path === "/v1/admin/affiliates")
      return route.fulfill({
        json: {
          items: [
            { id: member, code: "workshop", suspended: false, version: "1" },
          ],
          nextCursor: null,
        },
      });
    if (path.endsWith("/" + member))
      return route.fulfill({
        json: {
          program,
          suspended: false,
          note: null,
          customerId: null,
          offeredVersion: null,
          items: [],
          ledger: [],
          balances: [
            {
              currency: "USD",
              minorUnitDigits: 2,
              pendingMinor: 0,
              approvedMinor: reserved ? "470" : "500",
              paidMinor: 0,
            },
          ],
          reservedBatches:
            reserved && !recorded
              ? [
                  {
                    batchId: batch,
                    currency: "USD",
                    amountMinor: "500",
                    entryIds: [entry],
                  },
                ]
              : [],
          selfReferralReviews: [],
          nextCursor: null,
        },
      });
    expect(route.request().headers()["idempotency-key"]).toBeTruthy();
    if (path.endsWith("/payout-reservations")) {
      expect(route.request().postDataJSON()).toEqual({
        confirm: true,
        currency: "USD",
        expectedMinor: "500",
      });
      if (pending) {
        pending = false;
        return route.fulfill({
          status: 409,
          headers: { "Carvd-Affiliate-Action": "reconciliation-pending" },
          json: { error: { code: "invalid_request" } },
        });
      }
      reserved = true;
      return route.fulfill({ json: { resultId: batch } });
    }
    if (path.endsWith("/payout")) {
      expect(reserved).toBe(true);
      expect(route.request().postDataJSON()).toEqual({
        confirm: true,
        batchId: batch,
        currency: "USD",
        expectedMinor: "500",
        paidOn: "2026-11-25",
        method: "check",
        reference: "batch-fixture",
      });
      recorded = true;
      return route.fulfill({ json: { resultId: entry } });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto("/admin/commissions");
  await page.getByRole("link", { name: "workshop" }).click();
  const reserve = page.getByRole("button", { name: "Reserve USD payout" });
  await expect(reserve).toBeVisible();
  await privateScreen(page);
  await reserve.click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("reconciliation");
  await page.getByRole("button", { name: "Refresh balances" }).click();
  await reserve.click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Reserved USD payout" }),
  ).toBeVisible();
  await expect(reserve).toHaveCount(0);
  await privateScreen(page);
  await page.getByLabel("External payment date").fill("2026-11-25");
  await page.getByLabel("Payment method").selectOption("check");
  await page
    .getByLabel("External reference", { exact: true })
    .fill("batch-fixture");
  await page.getByRole("button", { name: "Record external payout" }).click();
  await expect(page.getByRole("dialog")).toContainText("USD 5.00");
  await privateScreen(page);
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByRole("status")).toContainText(
    "Record external payout confirmed",
  );
  expect(recorded).toBe(true);
});
test("opens referral capture in a fresh document after public analytics already mounted", async ({
  page,
}) => {
  let count = 0;
  await page.route("**/v1/referrals/exchange", (r) => {
    count++;
    return r.fulfill({ json: { accepted: false } });
  });
  await page.goto("/pricing");
  await expect(
    page.getByRole("button", { name: /buy license/i }).first(),
  ).toBeVisible();
  await page.evaluate(() => {
    Object.assign(window, { ordinaryPublicDocument: true });
    history.pushState({}, "", "/pricing#ref=next");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect.poll(() => count).toBe(1);
  await expect(page).toHaveURL(/\/pricing$/);
  expect(await page.evaluate(() => "ordinaryPublicDocument" in window)).toBe(
    false,
  );
  await expect(
    page.getByRole("button", { name: /buy license/i }).first(),
  ).toBeVisible();
});
test("a suspended member reads sales and past payouts in the private workspace", async ({
  page,
}) => {
  const paths: string[] = [];
  await page.route("**/v1/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    paths.push(path);
    if (path.endsWith("/get-session")) {
      const account = session("affiliate");
      return r.fulfill({
        json: { ...account, user: { ...account.user, suspended: true } },
      });
    }
    if (path.endsWith("/history"))
      return r.fulfill({
        json: {
          balances: [
            {
              currency: "KWD",
              minorUnitDigits: 3,
              pendingMinor: 1234,
              approvedMinor: 0,
              paidMinor: 5678,
            },
          ],
          items: [
            {
              id: entry,
              kind: "sale",
              occurredAt: "2026-11-02",
              currency: "KWD",
              amountMinor: 1234,
              status: "pending",
              email: "hidden-customer@example.invalid",
            },
            {
              id: batch,
              kind: "payout",
              occurredAt: "2026-11-02",
              paidOn: "2026-11-01",
              method: "check",
              currency: "KWD",
              amountMinor: -5678,
              status: "paid",
              reference: "batch-hidden-operator",
            },
          ],
          nextCursor: null,
        },
      });
    return r.fulfill({ status: 403 });
  });
  await page.goto("/affiliate/program");
  await expect(page.getByText(/membership is suspended/i)).toBeVisible();
  await page.getByRole("link", { name: "Sales", exact: true }).click();
  await expect(page.getByText("KWD 1.234", { exact: true })).toBeVisible();
  await privateScreen(page);
  await page.getByRole("link", { name: "Payouts", exact: true }).click();
  await expect(page.getByText("2026-11-01")).toBeVisible();
  await expect(page.getByText("KWD 5.678", { exact: true })).toBeVisible();
  await privateScreen(page);
  for (const v of ["hidden-customer@example.invalid", "batch-hidden-operator"])
    await expect(page.locator("body")).not.toContainText(v);
  expect(paths).not.toContain("/v1/affiliate/program");
  expect(paths).not.toContain("/v1/affiliate/invitation");
});
