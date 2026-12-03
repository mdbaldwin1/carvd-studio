import { expect, it } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import {
  cid,
  customer,
  fetchMock,
  open,
  page,
  response,
} from "./support-test-helpers";

it("searches by exact email and suffix in a POST body and paginates without publishing the query", async () => {
  open("/admin/customers");
  expect(
    await screen.findByRole("link", { name: customer.displayName }),
  ).toHaveAttribute("href", "/admin/customers/" + cid);
  fetchMock.mockImplementation(async (_path, opts) =>
    response(
      page([customer], JSON.parse(String(opts.body)).cursor ? null : cid),
    ),
  );
  const email = "private@example.invalid";
  fireEvent.change(screen.getByLabelText("Exact email"), {
    target: { value: email },
  });
  fireEvent.change(screen.getByLabelText(/license suffix/i), {
    target: { value: "9XZ1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  fireEvent.click(await screen.findByRole("button", { name: "Next page" }));
  await waitFor(() =>
    expect(fetchMock.mock.calls.at(-1)?.[1].body).toContain(cid),
  );
  for (const [path, opts] of fetchMock.mock.calls.slice(-2)) {
    expect(path).toBe("/v1/admin/customers/search");
    expect(opts.method).toBe("POST");
    expect(JSON.parse(String(opts.body))).toMatchObject({
      email,
      licenseSuffix: "9XZ1",
    });
  }
  expect(
    JSON.stringify([
      window.localStorage,
      window.sessionStorage,
      window.location.href,
    ]),
  ).not.toContain(email);
});
it.each(["Customer ID", "Provider order"])(
  "supports the %s search and clearing a filter",
  async (mode) => {
    open("/admin/customers");
    await screen.findByRole("link", { name: customer.displayName });
    fireEvent.change(screen.getByLabelText("Search by"), {
      target: {
        value: mode === "Customer ID" ? "customerId" : "providerOrderId",
      },
    });
    if (mode === "Provider order")
      fireEvent.change(screen.getByLabelText("Provider", { exact: true }), {
        target: { value: "lemonsqueezy" },
      });
    fireEvent.change(
      screen.getByLabelText(mode === "Customer ID" ? mode : "Order ID", {
        exact: true,
      }),
      { target: { value: mode === "Customer ID" ? cid : " Order-315 " } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() =>
      expect(
        JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1].body)),
      ).toMatchObject(
        mode === "Customer ID"
          ? { customerId: cid }
          : { provider: "lemonsqueezy", providerOrderId: " Order-315 " },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.at(-1)?.[0].split("?")[0]).toBe(
        "/v1/admin/customers",
      ),
    );
  },
);

it("keeps an imported display name containing an email masked in the directory and detail", async () => {
  const email = "legacy@fixture.invalid";
  fetchMock
    .mockResolvedValueOnce(
      response(page([{ ...customer, displayName: "Member <" + email + ">" }])),
    )
    .mockResolvedValueOnce(response({ ...customer, displayName: email }));
  open("/admin/customers");
  fireEvent.click(await screen.findByRole("link", { name: "View customer" }));
  await screen.findByRole("button", { name: "Reveal email" });
  expect(screen.queryByText(email, { exact: false })).toBeNull();
});
