import { expect, test } from "@playwright/test";

test("reveals a masked key with the keyboard, dismisses it and opens its customer", async ({
  page,
}) => {
  let publicAnalyticsRequests = 0;
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      /^\/(?:assets\/(?:PublicRoutes|analytics)-|_vercel\/(?:insights|speed-insights)|i\/v0\/e\/|e\/|flags\/)/.test(
        path,
      )
    )
      publicAnalyticsRequests++;
  });
  const id = "00000000-0000-4000-8000-000000000001";
  const key = "synthetic-support-reveal";
  await page.route("**/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/get-session"))
      return route.fulfill({
        json: {
          user: {
            id: "staff",
            role: "admin",
            emailVerified: true,
            suspended: false,
          },
          session: { id: "session", userId: "staff" },
        },
      });
    if (path.endsWith("/licenses/" + id + "/reveal")) {
      expect(route.request().postDataJSON()).toEqual({ confirm: true });
      expect(route.request().headers()["idempotency-key"]).toBeTruthy();
      return route.fulfill({ json: { key } });
    }
    if (path === "/v1/admin/licenses")
      return route.fulfill({
        json: {
          items: [
            {
              id,
              customerId: id,
              entitlementId: id,
              keyLastFour: "WXYZ",
              status: "active",
              activationLimit: 2,
              source: "manual",
              createdAt: "2026-01-01",
              replacedByLicenseId: null,
            },
          ],
          nextCursor: null,
        },
      });
    if (path.endsWith("/customers/" + id))
      return route.fulfill({
        json: { id, displayName: "Workshop member", createdAt: "2026-01-01" },
      });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto("/admin/licenses");
  const trigger = page.getByRole("button", { name: "Reveal key" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Reveal key" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Shift+Tab");
  await expect
    .poll(() => dialog.evaluate((el) => el.contains(document.activeElement)))
    .toBe(true);
  await dialog.getByRole("button", { name: "Confirm" }).focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByText(key)).toBeVisible();
  expect(
    await page.evaluate(() =>
      JSON.stringify([location.href, localStorage, sessionStorage]),
    ),
  ).not.toContain(key);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("link", { name: "View customer" }).click();
  await expect(
    page.getByRole("heading", { name: "Workshop member" }),
  ).toBeVisible();
  await expect(page.getByText(key)).toHaveCount(0);
  expect(publicAnalyticsRequests).toBe(0);
});

test("keeps the workspace closed during sign-out and requires a fresh session after failure", async ({
  page,
}) => {
  const id = "00000000-0000-4000-8000-000000000001";
  let signOutStarted!: () => void,
    failSignOut!: () => void,
    verifyStarted!: () => void,
    finishVerification!: () => void;
  const started = new Promise<void>((resolve) => {
    signOutStarted = resolve;
  });
  const pending = new Promise<void>((resolve) => {
    failSignOut = resolve;
  });
  const verifying = new Promise<void>((resolve) => {
    verifyStarted = resolve;
  });
  const verified = new Promise<void>((resolve) => {
    finishVerification = resolve;
  });
  let rechecking = false,
    commands = 0;
  await page.route("**/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/get-session")) {
      if (rechecking) {
        verifyStarted();
        await verified;
      }
      return route.fulfill({
        json: {
          user: {
            id: "staff",
            role: "admin",
            emailVerified: true,
            suspended: false,
          },
          session: { id: "session", userId: "staff" },
        },
      });
    }
    if (path.endsWith("/sign-out")) {
      signOutStarted();
      await pending;
      return route.fulfill({ status: 400, json: { code: "SIGN_OUT_FAILED" } });
    }
    if (path === "/v1/admin/licenses")
      return route.fulfill({
        json: {
          items: [
            {
              id,
              customerId: id,
              entitlementId: id,
              keyLastFour: "WXYZ",
              status: "active",
              activationLimit: 2,
              source: "manual",
              createdAt: "2026-01-01",
              replacedByLicenseId: null,
            },
          ],
          nextCursor: null,
        },
      });
    commands++;
    return route.fulfill({ json: { key: "synthetic-private-key" } });
  });
  await page.goto("/admin/licenses");
  const reveal = page.getByRole("button", { name: "Reveal key" });
  await expect(reveal).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await started;
  try {
    // A new reveal cannot be initiated while the original request is unresolved.
    if (await reveal.count()) {
      await reveal.click();
      await page.getByRole("button", { name: "Confirm" }).click();
    }
    expect(commands).toBe(0);
    await expect(reveal).toHaveCount(0);
    await expect(page.getByRole("navigation")).toHaveCount(0);
  } finally {
    failSignOut();
  }
  await expect(page.getByRole("alert")).toContainText("Sign-out");
  await expect(reveal).toHaveCount(0);
  rechecking = true;
  await page.getByRole("link", { name: "Check session" }).click();
  await verifying;
  try {
    await expect(reveal).toHaveCount(0);
    await expect(page.getByText("Checking your session…")).toBeVisible();
  } finally {
    finishVerification();
  }
  await expect(reveal).toBeVisible();
});
