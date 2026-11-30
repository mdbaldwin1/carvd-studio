import { expect, it } from "vitest";
import { screen } from "@testing-library/react";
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
