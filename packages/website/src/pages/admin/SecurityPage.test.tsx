import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import SecurityPage from "./SecurityPage";

const enable = vi.hoisted(() => vi.fn());
const verifyTotp = vi.hoisted(() => vi.fn());
const session = vi.hoisted(() => ({ twoFactorEnabled: false }));
vi.mock("../../auth/auth-client", () => ({
  authClient: {
    useSession: () => ({
      data: { user: { twoFactorEnabled: session.twoFactorEnabled } },
    }),
    twoFactor: { enable, verifyTotp },
  },
}));

beforeEach(() => {
  enable.mockReset();
  verifyTotp.mockReset();
  session.twoFactorEnabled = false;
});

it("shows authoritative enrollment status after a session rotation or revisit", () => {
  session.twoFactorEnabled = true;
  render(<SecurityPage />);

  expect(screen.getByRole("status")).toHaveTextContent(/enabled/i);
  expect(screen.queryByLabelText("Current password")).not.toBeInTheDocument();
});

it("keeps enrollment private until the current password is accepted", async () => {
  enable.mockResolvedValue({
    data: {
      method: "totp",
      totpURI: "otpauth://totp/Carvd%20Studio:admin?secret=PRIVATE",
      backupCodes: ["backup-one", "backup-two"],
    },
    error: null,
  });
  const user = userEvent.setup();
  render(<SecurityPage />);

  expect(screen.queryByText(/otpauth:/)).not.toBeInTheDocument();
  await user.type(
    screen.getByLabelText("Current password"),
    "private-password",
  );
  await user.click(
    screen.getByRole("button", { name: "Set up authenticator" }),
  );

  expect(await screen.findByText(/otpauth:\/\/totp/)).toBeVisible();
  expect(screen.getByLabelText("Authenticator QR code")).toBeVisible();
  expect(screen.getByText("backup-one")).toBeVisible();
  expect(screen.getByText("backup-two")).toBeVisible();
  expect(screen.queryByLabelText("Current password")).not.toBeInTheDocument();
});

it("retains enrollment after a rejected code and clears it after verification", async () => {
  enable.mockResolvedValue({
    data: {
      method: "totp",
      totpURI: "otpauth://totp/Carvd%20Studio:admin?secret=PRIVATE",
      backupCodes: ["backup-one"],
    },
    error: null,
  });
  verifyTotp
    .mockResolvedValueOnce({ data: null, error: { message: "invalid" } })
    .mockResolvedValueOnce({ data: { status: true }, error: null });
  const user = userEvent.setup();
  render(<SecurityPage />);
  await user.type(screen.getByLabelText("Current password"), "password");
  await user.click(
    screen.getByRole("button", { name: "Set up authenticator" }),
  );
  await user.type(await screen.findByLabelText("Authenticator code"), "000000");
  await user.click(
    screen.getByRole("button", { name: "Verify authenticator" }),
  );

  expect(await screen.findByRole("alert")).toHaveTextContent(
    /could not be verified/i,
  );
  expect(screen.getByText("backup-one")).toBeVisible();
  await user.clear(screen.getByLabelText("Authenticator code"));
  await user.type(screen.getByLabelText("Authenticator code"), "123456");
  await user.click(
    screen.getByRole("button", { name: "Verify authenticator" }),
  );

  expect(await screen.findByRole("status")).toHaveTextContent(/enabled/i);
  expect(screen.queryByText("backup-one")).not.toBeInTheDocument();
  expect(screen.queryByText(/otpauth:/)).not.toBeInTheDocument();
});

it("reports a rejected password and allows another attempt", async () => {
  enable
    .mockResolvedValueOnce({ data: null, error: { message: "invalid" } })
    .mockResolvedValueOnce({
      data: {
        method: "totp",
        totpURI: "otpauth://totp/account?secret=PRIVATE",
        backupCodes: [],
      },
      error: null,
    });
  const user = userEvent.setup();
  render(<SecurityPage />);
  const password = screen.getByLabelText("Current password");
  await user.type(password, "wrong-password");
  await user.click(
    screen.getByRole("button", { name: "Set up authenticator" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /could not start/i,
  );

  await user.clear(password);
  await user.type(password, "right-password");
  await user.click(
    screen.getByRole("button", { name: "Set up authenticator" }),
  );
  expect(await screen.findByLabelText("Authenticator code")).toBeVisible();
});

it("rejects a non-TOTP enrollment response without exposing setup", async () => {
  enable.mockResolvedValue({ data: { method: "otp" }, error: null });
  const user = userEvent.setup();
  render(<SecurityPage />);
  await user.type(screen.getByLabelText("Current password"), "password");
  await user.click(
    screen.getByRole("button", { name: "Set up authenticator" }),
  );

  expect(await screen.findByRole("alert")).toHaveTextContent(
    /could not start/i,
  );
  expect(
    screen.queryByLabelText("Authenticator QR code"),
  ).not.toBeInTheDocument();
});

it("prevents duplicate enrollment submissions while pending", async () => {
  let finish: ((value: unknown) => void) | undefined;
  enable.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const user = userEvent.setup();
  render(<SecurityPage />);
  await user.type(screen.getByLabelText("Current password"), "password");
  const submit = screen.getByRole("button", { name: "Set up authenticator" });
  await user.click(submit);

  expect(submit).toBeDisabled();
  expect(enable).toHaveBeenCalledTimes(1);
  finish?.({
    data: {
      method: "totp",
      totpURI: "otpauth://totp/account?secret=PRIVATE",
      backupCodes: [],
    },
    error: null,
  });
  expect(await screen.findByLabelText("Authenticator code")).toBeVisible();
});
