import { expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { open, cid } from "./support-test-helpers";
import { serve, submit, field, detail } from "./affiliate-test-helpers";
it.each([
  ["Offer revised terms", "terms", { rateBps: 3200, windowDays: 45 }],
  ["Suspend membership", "status", { status: "suspended" }],
  ["Reactivate membership", "status", { status: "active" }],
  ["Rotate referral code", "code", { operation: "generate" }],
  ["Revoke referral code", "code", { operation: "revoke" }],
  [
    "Issue complimentary license",
    "complimentary-license",
    { createCustomer: true },
  ],
  ["Link and issue license", "complimentary-license", { customerId: cid }],
] as const)("confirms %s for a specific member", async (label, path, body) => {
  serve({ ...detail, suspended: label === "Reactivate membership" });
  open("/admin/affiliates/" + cid);
  await screen.findByText("future-version");
  if (path === "terms") {
    field("Commission rate (basis points)", "3200");
    field("Attribution window (days)", "45");
  }
  if (path === "complimentary-license") {
    field(
      "Customer decision",
      label.startsWith("Link") ? "existing" : "create",
    );
    if (label.startsWith("Link")) field("Customer ID", cid);
  }
  await submit(label, "affiliates/" + cid + "/" + path, body);
  expect(await screen.findByText("future-version")).toBeVisible();
});
