import { expect, it } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import { axe } from "vitest-axe";
import {
  open,
  cid,
  did,
  lid,
  fetchMock,
  response,
} from "./support-test-helpers";
import { serve, detail, field, submit } from "./affiliate-test-helpers";
const base = "affiliates/" + cid + "/";
const route = "/admin/commissions/" + cid;
it("opens a single member's commission record from the directory", async () => {
  serve();
  open("/admin/commissions");
  expect(await screen.findByRole("link", { name: "workshop" })).toHaveAttribute(
    "href",
    route,
  );
});
it.each([
  ["Approve matured USD entries", "approve", { currency: "USD" }],
  [
    "Reserve USD payout",
    "payout-reservations",
    { currency: "USD", expectedMinor: "90071992547409931" },
  ],
  ["Approve referral", "review", { purchaseId: did, decision: "approve" }],
  ["Decline referral", "review", { purchaseId: did, decision: "decline" }],
  [
    "Add correcting entry",
    "adjust",
    { currency: "JPY", amountMinor: "-46", reason: "payout_correction" },
  ],
] as const)(
  "confirms %s against the server's immutable record",
  async (label, path, body) => {
    serve();
    open(route);
    await screen.findByText("event-evidence");
    expect(screen.getByText("attribution-id")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Inspect purchase evidence" }),
    ).toHaveAttribute("href", "/admin/customers/" + cid);
    expect(
      screen.queryByRole("button", { name: "Record external payout" }),
    ).toBeNull();
    if (path === "adjust") {
      field("Currency", "JPY");
      field("Signed amount (minor units)", "-46");
      field("Correction reason", "payout_correction");
    }
    await submit(label, base + path, body);
  },
);
it.each(["Record external payout", "Abandon unsent batch"])(
  "offers %s only for the exact previously reserved batch",
  async (label) => {
    serve({
      ...detail,
      reservedBatches: [
        { currency: "USD", batchId: did, amountMinor: "17", entryIds: [lid] },
      ],
    });
    const { container } = open(route);
    await screen.findByText("event-evidence");
    expect(
      screen.queryByRole("button", { name: "Reserve USD payout" }),
    ).toBeNull();
    expect((await axe(container)).violations).toEqual([]);
    if (label.startsWith("Record")) {
      field("External payment date", "2026-10-15");
      field("Payment method", "check");
      field("External reference", "batch-manual");
    }
    await submit(
      label,
      base +
        (label.startsWith("Record") ? "payout" : "payout-reservations/abandon"),
      {
        currency: "USD",
        batchId: did,
        ...(label.startsWith("Record")
          ? {
              expectedMinor: "17",
              paidOn: "2026-10-15",
              method: "check",
              reference: "batch-manual",
            }
          : {}),
      },
    );
  },
);
it("refreshes after a reconciliation conflict before offering a new reservation", async () => {
  let reads = 0;
  fetchMock.mockImplementation(async (_path, opts) => {
    if (opts.method === "POST")
      return new Response("", {
        status: 409,
        headers: { "Carvd-Affiliate-Action": "reconciliation-pending" },
      });
    reads++;
    return response(detail);
  });
  open(route);
  fireEvent.click(
    await screen.findByRole("button", { name: "Reserve JPY payout" }),
  );
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Confirm" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(/reconcil/i);
  fireEvent.click(screen.getByRole("button", { name: "Refresh balances" }));
  await screen.findByRole("button", { name: "Reserve JPY payout" });
  expect(reads).toBeGreaterThan(1);
});
it("reuses the same command key and signed amount when the correction receipt is lost", async () => {
  let attempt = 0;
  fetchMock.mockImplementation(async (_path, opts) =>
    opts.method === "POST"
      ? ++attempt === 1
        ? new Response(null, { status: 503 })
        : response({ resultId: did })
      : response(detail),
  );
  open(route);
  await screen.findByText("event-evidence");
  field("Currency", "USD");
  field("Signed amount (minor units)", "-17");
  field("Correction reason", "sale_correction");
  fireEvent.click(screen.getByRole("button", { name: "Add correcting entry" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Confirm" }));
  await dialog.findByRole("alert");
  fireEvent.click(dialog.getByRole("button", { name: "Confirm" }));
  await screen.findByText(/Add correcting entry confirmed/);
  const requests = fetchMock.mock.calls.filter(([, o]) => o.method === "POST");
  expect(requests).toHaveLength(2);
  expect(requests[1][1].headers).toEqual(requests[0][1].headers);
  expect(requests[1][1].body).toBe(requests[0][1].body);
});
