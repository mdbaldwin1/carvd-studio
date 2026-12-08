import { expect, it } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import {
  auth,
  fetcher,
  invitation,
  open,
  program,
} from "./portal-test-helpers";
it("discovers a verified customer's offer on sign-in and claims only the explicitly accepted version", async () => {
  auth.role = "customer";
  open("/sign-in");
  expect(await screen.findByText(invitation.agreement)).toBeVisible();
  expect(screen.getByText(invitation.disclosure)).toBeVisible();
  const accept = screen.getByRole("button", { name: "Accept agreement" });
  expect(accept).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /version 2/i }));
  fireEvent.click(accept);
  await waitFor(() =>
    expect(fetcher).toHaveBeenCalledWith(
      "/v1/affiliate/claim",
      expect.objectContaining({
        body: JSON.stringify({
          invitationId: invitation.id,
          agreementVersion: "2",
          claimToken: invitation.claimToken,
          accept: true,
        }),
      }),
    ),
  );
  expect(document.body).not.toHaveTextContent(invitation.claimToken);
  expect(
    JSON.stringify([
      window.localStorage,
      window.sessionStorage,
      window.location.href,
    ]),
  ).not.toContain(invitation.claimToken);
});
it("shows accepted terms, the referral link, license, and proposed revision separately", async () => {
  open("/affiliate/program");
  expect(await screen.findByText(program.agreement)).toBeVisible();
  expect(await screen.findByText(invitation.agreement)).toBeVisible();
  expect(
    screen.getByRole("link", { name: /pricing.*ref=shop-code/i }),
  ).toHaveAttribute("href", window.location.origin + "/pricing#ref=shop-code");
  expect(screen.getByText("my-license")).toBeVisible();
});
it("preserves history navigation for a suspended affiliate without requesting active-only data", async () => {
  auth.suspended = true;
  open("/affiliate/program");
  expect(await screen.findByText(/membership is suspended/i)).toBeVisible();
  expect(screen.getByRole("link", { name: "Sales" })).toBeVisible();
  expect(fetcher).not.toHaveBeenCalled();
});
it("opens the invitation for a verified invitee visiting the affiliate workspace directly", async () => {
  auth.role = "customer";
  open("/affiliate");
  expect(await screen.findByText(invitation.agreement)).toBeVisible();
  expect(fetcher.mock.calls.map(([p]) => p)).toEqual([
    "/v1/affiliate/invitation",
  ]);
});
it("opens an accepted member's program when the invitation entry is revisited", async () => {
  open("/affiliate/invitation");
  expect(await screen.findByText(program.agreement)).toBeVisible();
});

it.each([
  ["affiliate", 401],
  ["customer", 401],
  ["affiliate", 403],
  ["customer", 403],
] as const)(
  "removes all private state on a refused %s claim (%s)",
  async (role, status) => {
    auth.role = role;
    fetcher.mockImplementation(async (path) =>
      path.endsWith("claim")
        ? new Response(null, { status })
        : Response.json(path.endsWith("invitation") ? { invitation } : program),
    );
    open(role === "affiliate" ? "/affiliate/program" : "/affiliate/invitation");
    await screen.findByText(invitation.agreement);
    if (role === "affiliate")
      await screen.findByText(program.complimentaryLicenseId);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Accept agreement" }));
    await waitFor(() =>
      expect(screen.queryByText(invitation.agreement)).toBeNull(),
    );
    for (const value of [
      invitation.disclosure,
      program.agreement,
      program.complimentaryLicenseId,
      program.referralCode,
    ])
      expect(document.body).not.toHaveTextContent(value);
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  },
);
it("closes the standalone invitation on an unauthorized discovery read", async () => {
  auth.role = "customer";
  fetcher.mockResolvedValue(new Response(null, { status: 403 }));
  open("/affiliate/invitation");
  expect(
    await screen.findByRole("heading", {
      name: "Affiliate session unavailable",
    }),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});
