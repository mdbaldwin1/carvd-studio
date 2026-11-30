import { expect, test } from "@playwright/test";

test("reveals a masked key with the keyboard, dismisses it and opens its customer", async ({
  page,
}) => {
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
});
