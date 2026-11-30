import { expect, it } from "vitest";
import { screen, fireEvent } from "@testing-library/react";
import { audit, fetchMock, open, page, response } from "./support-test-helpers";
it("displays the redacted audit fields, retries errors and handles an empty page", async () => {
  fetchMock
    .mockResolvedValueOnce(
      new Response("sensitive diagnostic", { status: 503 }),
    )
    .mockResolvedValueOnce(response(page([audit], audit.id)))
    .mockResolvedValueOnce(response(page([])));
  open("/admin/audit");
  expect(await screen.findByRole("alert")).not.toHaveTextContent(
    "sensitive diagnostic",
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  for (const value of [
    audit.action,
    audit.actorId,
    audit.requestId,
    audit.targetId,
  ])
    expect(await screen.findByText(value, { exact: false })).toBeVisible();
  expect(screen.getByText(/Activation limit/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  expect(await screen.findByText(/No audit events/i)).toBeVisible();
});
