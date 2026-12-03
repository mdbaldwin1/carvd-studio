import { expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { open } from "./portal-test-helpers";
it("shows redacted sales and adjustments with their server statuses", async () => {
  open("/affiliate/sales");
  expect(await screen.findByText("Sale")).toBeVisible();
  expect(screen.getByText("Adjustment")).toBeVisible();
  expect(screen.getByText("approved")).toBeVisible();
  for (const hidden of [
    "buyer@example.invalid",
    "private-signal",
    "batch-secret",
  ])
    expect(document.body).not.toHaveTextContent(hidden);
});
