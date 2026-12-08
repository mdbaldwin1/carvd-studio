import { expect, it, vi } from "vitest";
import {
  screen,
  fireEvent,
  waitFor,
  within,
  act,
} from "@testing-library/react";
import { axe } from "vitest-axe";
import {
  cid,
  lid,
  did,
  customer,
  device,
  fetchMock,
  fixture,
  open,
  page,
  response,
  dialogFor,
  confirm,
  signOut,
  identity,
} from "./support-test-helpers";
const detail = "/admin/customers/" + cid;
it("loads independent sections with scoped cursors and scoped retry", async () => {
  let failed = true;
  fetchMock.mockImplementation(async (path) => {
    if (path.includes("/purchases") && failed) {
      failed = false;
      return new Response(null, { status: 503 });
    }
    if (path.includes("/devices"))
      return response(
        path.includes("cursor=") ? page([]) : page([device], did),
      );
    return response(fixture(path));
  });
  const { container } = open(detail);
  await screen.findByRole("heading", { name: customer.displayName });
  for (const name of [
    "Purchases",
    "Entitlements",
    "Licenses",
    "Devices",
    "Audit activity",
  ])
    expect(await screen.findByRole("region", { name })).toBeVisible();
  expect(await screen.findByText("desktop.perpetual")).toBeVisible();
  const purchases = within(screen.getByRole("region", { name: "Purchases" }));
  fireEvent.click(await purchases.findByRole("button", { name: "Try again" }));
  expect(await purchases.findByText("Order-315")).toBeVisible();
  const before = fetchMock.mock.calls.length;
  fireEvent.click(
    within(screen.getByRole("region", { name: "Devices" })).getByRole(
      "button",
      { name: "Next page" },
    ),
  );
  await screen.findByText("No devices.");
  expect(fetchMock.mock.calls.slice(before)).toHaveLength(1);
  expect(fetchMock.mock.calls.at(-1)?.[0]).toContain("cursor=" + did);
  expect((await axe(container)).violations).toEqual([]);
});
it.each([
  ["Resend license", "licenses/" + lid + "/resend", { deliveryId: did }],
  [
    "Replace license",
    "licenses/" + lid + "/replace",
    { licenseId: did, offlineCertificatesRemainValid: true },
  ],
  [
    "Revoke license",
    "licenses/" + lid + "/revoke",
    { licenseId: lid, status: "revoked", offlineCertificatesRemainValid: true },
  ],
  [
    "Deactivate device",
    "devices/" + did + "/deactivate",
    { deviceId: did, deactivated: true },
  ],
  [
    "Issue complimentary license",
    "customers/" + cid + "/licenses",
    { licenseId: lid },
  ],
] as const)(
  "confirms %s against the selected record",
  async (action, path, receipt) => {
    open(detail);
    const dialog = await dialogFor(action);
    expect(
      fetchMock.mock.calls.some(([, opts]) => opts.method === "POST"),
    ).toBe(false);
    if (action === "Replace license" || action === "Revoke license")
      expect(dialog.getByText(/offline certificates/i)).toHaveTextContent(
        /cannot be remotely erased/i,
      );
    if (action === "Issue complimentary license")
      fireEvent.change(dialog.getByLabelText("Activation limit"), {
        target: { value: "3" },
      });
    fetchMock.mockResolvedValueOnce(response(receipt));
    confirm(dialog);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const post = fetchMock.mock.calls.find(
      ([, opts]) => opts.method === "POST",
    )!;
    expect(post[0]).toBe("/v1/admin/" + path);
    expect(JSON.parse(String(post[1].body))).toEqual(
      action === "Issue complimentary license"
        ? { confirm: true, activationLimit: 3 }
        : { confirm: true },
    );
    expect(
      new window.Headers(post[1].headers).get("Idempotency-Key"),
    ).toBeTruthy();
  },
);
it.each(["timeout", "close", "navigation", "unmount", "sign-out", "pagehide"])(
  "clears a revealed value on %s",
  async (mode) => {
    const view = open(detail);
    const email = mode === "timeout" || mode === "navigation";
    const value = email ? "private@fixture.invalid" : "synthetic-private-value";
    const dialog = await dialogFor(email ? "Reveal email" : "Reveal key");
    expect(screen.queryByText(value)).toBeNull();
    fetchMock.mockResolvedValueOnce(
      response(email ? { email: value } : { key: value }),
    );
    if (mode === "timeout") vi.useFakeTimers();
    await act(async () => confirm(dialog));
    expect(dialog.getByText(value)).toBeVisible();
    expect(
      JSON.stringify([
        window.localStorage,
        window.sessionStorage,
        window.location.href,
      ]),
    ).not.toContain(value);
    if (mode === "timeout") {
      // Verify the bounded lifetime with the timer scheduled by the reveal.
      await act(async () => {
        vi.advanceTimersByTime(60000);
      });
    } else if (mode === "navigation") {
      fireEvent.click(
        screen.getByRole("link", { name: "Audit", hidden: true }),
      );
    } else if (mode === "sign-out") {
      signOut.mockImplementation(() => new Promise(() => {}));
      fireEvent.click(
        screen.getByRole("button", { name: "Sign out", hidden: true }),
      );
    } else if (mode === "unmount") view.unmount();
    else if (mode === "pagehide")
      fireEvent(window, new window.Event("pagehide"));
    else fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    expect(screen.queryByText(value)).toBeNull();
  },
);
it("explains fresh authentication and removes support data on a rejected session", async () => {
  open(detail);
  const dialog = await dialogFor("Reveal email");
  fetchMock.mockResolvedValueOnce(
    new Response(null, {
      status: 403,
      headers: { "Carvd-Auth-Challenge": "recent-totp" },
    }),
  );
  confirm(dialog);
  expect(await dialog.findByRole("alert")).toHaveTextContent(
    /sign.*in.*authenticator/i,
  );
  fireEvent.click(dialog.getByRole("button", { name: /close|cancel/i }));
  const next = await dialogFor("Reveal email");
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
  confirm(next);
  expect(await screen.findByRole("alert")).toHaveTextContent(/session/i);
  expect(screen.queryByText("Shop tablet")).toBeNull();
});

it("discards an earlier administrator session's reveal on account or session replacement", async () => {
  const view = open(detail);
  const dialog = await dialogFor("Reveal email");
  const email = "former-session@example.invalid";
  fetchMock.mockResolvedValueOnce(response({ email }));
  confirm(dialog);
  expect(await dialog.findByText(email)).toBeVisible();
  identity.session = "replacement";
  view.refreshSession();
  expect(screen.queryByText(email)).toBeNull();
});
it("keeps a late reveal out of a closed dialog", async () => {
  open(detail);
  const dialog = await dialogFor("Reveal key");
  let deliver!: (r: Response) => void;
  fetchMock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        deliver = resolve;
      }),
  );
  confirm(dialog);
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await act(async () => deliver(response({ key: "late-private-value" })));
  expect(screen.queryByText("late-private-value")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("shows the member and sale-time evidence alongside an attributed purchase", async () => {
  fetchMock.mockImplementation(async (path) =>
    response(
      path.endsWith("/purchases")
        ? page([
            {
              id: did,
              provider: "stripe",
              purchasedAt: "2026-10-01",
              affiliateAttribution: {
                affiliateId: cid,
                version: "sale-version",
                evidence: "coupon",
                details: { couponId: "shop-coupon" },
                basis: "net",
                rateBps: 3000,
                holdDays: 30,
                windowDays: 30,
                currency: "MGA",
                currencyExponent: 2,
                netMinor: "100",
                totalMinor: "105",
                eligibility: "self_review",
              },
            },
          ])
        : fixture(path),
    ),
  );
  open(detail);
  expect(await screen.findByText("shop-coupon")).toBeVisible();
  expect(screen.getByText("sale-version")).toBeVisible();
  expect(
    screen.getByRole("link", { name: "View affiliate commissions" }),
  ).toHaveAttribute("href", "/admin/commissions/" + cid);
});

it("focuses the success message after the selected device is deactivated", async () => {
  let deactivated = false;
  fetchMock.mockImplementation(async (path) => {
    if (path.endsWith("/deactivate")) {
      deactivated = true;
      return response({ deviceId: did, deactivated });
    }
    if (path.endsWith("/devices") && deactivated)
      return response(page([{ ...device, deactivatedAt: "2026-11-01" }]));
    return response(fixture(path));
  });
  open(detail);
  const trigger = await screen.findByRole("button", {
    name: "Deactivate device",
  });
  trigger.focus();
  confirm(await dialogFor("Deactivate device"));
  await screen.findByText("Inactive");
  expect(
    screen.queryByRole("button", { name: "Deactivate device" }),
  ).toBeNull();
  expect(screen.getByText("Device deactivated.")).toHaveFocus();
});

it("displays the partial refund in settlement units and pages certificate issuances", async () => {
  const cursor = "2026-01-01T00:00:00.000000Z_" + did;
  fetchMock.mockImplementation(async (path) => {
    const url = new URL(path, "http://localhost");
    if (url.pathname.endsWith("/purchases"))
      return response(
        page([
          {
            id: lid,
            provider: "stripe",
            status: "paid",
            purchasedAt: "2026-01-01",
            refundedAt: null,
            refund: {
              state: "partial",
              amountMinor: "12345",
              currency: "KWD",
              currencyExponent: 3,
            },
          },
        ]),
      );
    if (url.pathname.endsWith("/certificates")) {
      if (url.searchParams.get("cursor") === cursor) return response(page([]));
      return response(
        page(
          [
            {
              id: did,
              licenseId: lid,
              activationId: cid,
              issuedAt: "2026-04-03T12:34:56Z",
            },
          ],
          cursor,
        ),
      );
    }
    return response(fixture(path));
  });
  open(detail);
  const purchases = within(
    await screen.findByRole("region", { name: "Purchases" }),
  );
  expect(await purchases.findByText("Partially refunded")).toBeVisible();
  expect(purchases.getByText("KWD 12.345")).toBeVisible();
  const history = within(
    await screen.findByRole("region", { name: "Certificate history" }),
  );
  expect(await history.findByText(lid)).toBeVisible();
  expect(history.getByText(cid)).toBeVisible();
  expect(history.getByText("Issued")).toBeVisible();
  fireEvent.click(history.getByRole("button", { name: "Next page" }));
  expect(
    await history.findByText("No recorded certificate issuances."),
  ).toBeVisible();
});
