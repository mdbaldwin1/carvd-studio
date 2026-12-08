import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { supportRequest } from "../../api/admin";
import AdminDashboardPage from "./AdminDashboardPage";

vi.mock("../../api/admin", () => ({ supportRequest: vi.fn() }));
it("shows operational counts, a manifest gate, and exact currency balances", async () => {
  vi.mocked(supportRequest).mockResolvedValue({
    customers: 4,
    missingCustomerEmails: 2,
    missingLicenseKeys: 0,
    deliveryHeld: 2,
    deliveryFailed: 19,
    recentStripePaymentFailures: 3,
    stripeFulfilled: 3,
    reconciliationPending: 2,
    activeDevices: 5,
    pendingReviews: 1,
    reservedBatches: 1,
    recordedBatches: 0,
    balances: [
      {
        currency: "USD",
        minorUnitDigits: 2,
        pendingMinor: "9007199254740993",
        approvedMinor: "0",
        reservedMinor: "0",
        dueMinor: "100",
        dueMembers: "1",
        paidMinor: "0",
      },
    ],
  });
  render(<AdminDashboardPage />);
  expect(await screen.findByText("USD 90,071,992,547,409.93")).toBeVisible();
  expect(
    screen.getByRole("definition", { name: "Failed deliveries" }),
  ).toHaveTextContent("19");
  expect(
    screen.getByRole("definition", { name: "Held by payment restriction" }),
  ).toHaveTextContent("2");
  expect(
    screen.getByRole("definition", {
      name: "Customers missing email recovery",
    }),
  ).toHaveTextContent("2");
  expect(screen.getByRole("columnheader", { name: "Due" })).toBeVisible();
  expect(
    screen.getByRole("columnheader", { name: "Members due" }),
  ).toBeVisible();
  expect(
    screen.getByRole("heading", {
      name: "Commerce failures in the last 24 hours",
    }),
  ).toBeVisible();
  expect(screen.getByText(/Recovery data is incomplete/)).toBeVisible();
  expect(screen.getByText(/manifest replay/i)).toBeVisible();
});

it.each([
  [0, 0, "No customer or license records to verify."],
  [2, 1, "All customer and license records have recovery copies."],
])(
  "describes recovery coverage for %s customers and %s licenses",
  async (customers, totalLicenses, message) => {
    vi.mocked(supportRequest).mockResolvedValue({
      customers,
      totalLicenses,
      missingCustomerEmails: 0,
      missingLicenseKeys: 0,
      balances: [],
    });
    render(<AdminDashboardPage />);
    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.getByText("No commission or payout balances.")).toBeVisible();
  },
);
