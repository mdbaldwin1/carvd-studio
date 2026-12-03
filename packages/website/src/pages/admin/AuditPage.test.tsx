import { expect, it } from "vitest";
import { screen, fireEvent, within } from "@testing-library/react";
import { audit, fetchMock, open, page, response } from "./support-test-helpers";
it("displays the redacted audit fields, retries errors and handles an empty page", async () => {
  const earlier = {
    ...audit,
    id: "00000000-0000-4000-8000-000000000004",
    action: "license.issue",
    createdAt: "2025-12-31T23:59:59.123456Z",
  };
  const cursor = earlier.createdAt + "_" + earlier.id;
  fetchMock
    .mockResolvedValueOnce(
      new Response("sensitive diagnostic", { status: 503 }),
    )
    .mockResolvedValueOnce(response(page([audit, earlier], cursor)))
    .mockResolvedValueOnce(response(page([])));
  open("/admin/audit");
  expect(await screen.findByRole("alert")).not.toHaveTextContent(
    "sensitive diagnostic",
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  const first = (
    await screen.findByRole("heading", { name: audit.action })
  ).closest("li")!;
  for (const value of [audit.actorId, audit.requestId, audit.targetId])
    expect(within(first).getByText(value)).toBeVisible();
  expect(within(first).getByText("Activation limit")).toBeVisible();
  expect(
    screen
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent),
  ).toEqual([audit.action, earlier.action]);
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  expect(await screen.findByText(/No audit events/i)).toBeVisible();
  expect(
    new URL(
      fetchMock.mock.calls.at(-1)![0],
      "http://localhost",
    ).searchParams.get("cursor"),
  ).toBe(cursor);
});
