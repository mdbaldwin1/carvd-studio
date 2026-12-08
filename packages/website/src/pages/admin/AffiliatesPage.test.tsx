import { expect, it } from "vitest";
import { screen, within, fireEvent } from "@testing-library/react";
import { open, cid } from "./support-test-helpers";
import { serve, submit, field } from "./affiliate-test-helpers";
it("opens a member and requires confirmation to invite the entered address", async () => {
  serve();
  open("/admin/affiliates");
  expect(await screen.findByRole("link", { name: "workshop" })).toHaveAttribute(
    "href",
    "/admin/affiliates/" + cid,
  );
  field("Invitation email", "member@example.invalid");
  await submit("Invite affiliate", "affiliate-invitations", {
    email: "member@example.invalid",
  });
});

it("keeps tab and reverse tab inside the invitation confirmation", async () => {
  serve();
  open("/admin/affiliates");
  await screen.findByLabelText("Invitation email");
  field("Invitation email", "member@example.invalid");
  fireEvent.click(
    await screen.findByRole("button", { name: "Invite affiliate" }),
  );
  const dialog = within(await screen.findByRole("dialog"));
  const first = dialog.getByRole("button", { name: "Cancel" });
  const last = dialog.getByRole("button", { name: "Confirm" });
  last.focus();
  fireEvent.keyDown(last, { key: "Tab" });
  expect(first).toHaveFocus();
  fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
  expect(last).toHaveFocus();
});
