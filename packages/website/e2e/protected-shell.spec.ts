import { expect, test } from "@playwright/test";

test("opens a clean protected document when an existing public tab changes route", async ({
  page,
}) => {
  await page.route("**/v1/auth/get-session*", (route) =>
    route.fulfill({ json: null }),
  );
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.evaluate(() => {
    // A same-document navigation has the old window until the boundary reloads.
    Object.assign(window, { publicDocument: true });
    history.pushState({}, "", "/sign-in");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  expect(await page.evaluate(() => "publicDocument" in window)).toBe(false);
  expect(
    await page
      .locator(
        'script[src*="insights"], script[src*="speed-insights"], script[src*="posthog"]',
      )
      .count(),
  ).toBe(0);
  await page.getByRole("button", { name: "Forgot password?" }).click();
  await expect(page.getByRole("textbox", { name: "Email" })).toBeVisible();
});

test("uses the same-origin session to sign in and sign out without storing credentials", async ({
  page,
}) => {
  let signedIn = false;
  const requests: string[] = [];
  const user = {
    id: "staff",
    name: "Member",
    email: "operator@example.test",
    emailVerified: true,
    role: "admin",
    suspended: false,
  };
  await page.route("**/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    if (path === "/v1/auth/sign-in/email") {
      expect(route.request().postDataJSON()).toMatchObject({
        email: user.email,
        password: "test-password",
      });
      signedIn = true;
      return route.fulfill({
        json: { user, token: "synthetic-session", redirect: false },
      });
    }
    if (path === "/v1/auth/sign-out") {
      signedIn = false;
      return route.fulfill({ json: { success: true } });
    }
    if (path === "/v1/auth/get-session")
      return route.fulfill({
        json: signedIn
          ? {
              user,
              session: {
                id: "local",
                userId: user.id,
                token: "synthetic-session",
              },
            }
          : null,
      });
    if (path === "/v1/admin/summary")
      return route.fulfill({
        json: {
          customers: 5,
          activeDevices: 8,
          activeLicenses: 6,
          deliveryFailed: 2,
          balances: [],
        },
      });
    return route.fulfill({ status: 404 });
  });
  await page.goto("/admin");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill("test-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(
    page.getByRole("heading", { name: "Administration overview" }),
  ).toBeVisible();
  await expect(
    page.getByRole("term").filter({ hasText: /^Customers$/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("definition").filter({ hasText: /^5$/ }),
  ).toBeVisible();
  const stored = await page.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage]),
  );
  for (const privateValue of [user.email, "test-password", "synthetic-session"])
    expect(stored).not.toContain(privateValue);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  expect(requests).toContain("/v1/auth/sign-out");
});

test("opens workspace sign-in from the public footer", async ({ page }) => {
  await page.route("**/v1/auth/get-session*", (route) =>
    route.fulfill({ json: null }),
  );
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "Footer navigation" })
    .getByRole("link", { name: "Sign in" })
    .click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});
test("submits the forgotten password and emailed reset forms through the real auth client", async ({
  page,
}) => {
  const email = "member@example.test";
  let requested = false,
    reset = false;
  await page.route("**/v1/auth/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/request-password-reset")) {
      expect(route.request().postDataJSON()).toMatchObject({
        email,
        redirectTo: "http://localhost:4173/sign-in",
      });
      requested = true;
    }
    if (path.endsWith("/reset-password")) {
      expect(route.request().postDataJSON()).toMatchObject({
        newPassword: "new-password",
        token: "one-time-opaque",
      });
      reset = true;
    }
    return route.fulfill({
      json: path.endsWith("/get-session") ? null : { status: true },
    });
  });
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Forgot password?" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("status")).toContainText("receive a reset link");
  expect(requested).toBe(true);
  await page.goto("/sign-in?token=expired-legacy-token");
  await expect(page).toHaveURL("/sign-in");
  await expect(page.getByLabel("New password")).toHaveCount(0);
  await page.goto("/sign-in#reset=one-time-opaque");
  await page.getByLabel("New password").fill("new-password");
  await expect(page).toHaveURL("/sign-in");
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page.getByRole("status")).toContainText("Password updated");
  expect(reset).toBe(true);
});

test("keeps emailed capabilities out of HTTP URLs and waits for the owner's confirmation", async ({
  page,
}) => {
  const verify = "v".repeat(43),
    reset = "r".repeat(24);
  const paths: string[] = [];
  let confirmations = 0,
    resets = 0;
  page.on("request", (request) => paths.push(request.url()));
  await page.route("**/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/v1/auth/confirm-email") {
      expect(route.request().method()).toBe("POST");
      expect(route.request().postDataJSON()).toEqual({ token: verify });
      confirmations++;
      return route.fulfill({ json: { verified: true } });
    }
    if (path === "/v1/auth/reset-password") {
      const body = route.request().postDataJSON();
      expect(body.token).toBe(reset);
      expect(body.newPassword).toBe("owner-password");
      resets++;
      return route.fulfill({ json: { status: true } });
    }
    return route.fulfill({ json: null });
  });
  await page.goto("/sign-in#verify=" + verify);
  const confirm = page.getByRole("button", { name: "Confirm my email" });
  await expect(confirm).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  expect(confirmations).toBe(0);
  await confirm.click();
  await expect(page.getByText(/email verified/i)).toBeVisible();
  await page.goto("/sign-in#reset=" + reset);
  await page.getByLabel("New password").fill("owner-password");
  expect(new URL(page.url()).hash).toBe("");
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page.getByText(/password updated/i)).toBeVisible();
  expect(confirmations).toBe(1);
  expect(resets).toBe(1);
  expect(
    paths.some((path) => path.includes(reset) || path.includes(verify)),
  ).toBe(false);
  expect(
    await page.evaluate(() =>
      JSON.stringify([history.state, localStorage, sessionStorage]),
    ),
  ).not.toMatch(/v{43}|r{24}/);
});
