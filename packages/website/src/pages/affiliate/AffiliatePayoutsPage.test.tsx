import { expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { axe } from "vitest-axe";
import { open } from "./portal-test-helpers";
it("shows exact currency totals, external date and method without internal references", async () => {
  const { container } = open("/affiliate/payouts");
  expect(await screen.findByText(/900,719,925,474,099\.31/)).toBeVisible();
  expect(screen.getByText("2026-10-02")).toBeVisible();
  expect(screen.getByText("bank transfer")).toBeVisible();
  expect(document.body).not.toHaveTextContent("batch-secret");
  expect((await axe(container)).violations).toEqual([]);
});
