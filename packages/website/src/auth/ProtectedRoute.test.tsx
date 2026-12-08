import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { axe } from "vitest-axe";
import { beforeEach, expect, it, vi } from "vitest";
import App from "../App";

const client = vi.hoisted(() => ({
  useSession: vi.fn(),
  signIn: { email: vi.fn() },
  signUp: { email: vi.fn() },
  twoFactor: { verifyTotp: vi.fn() },
  signOut: vi.fn(),
  requestPasswordReset: vi.fn(),
  resetPassword: vi.fn(),
}));
vi.mock("./auth-client", () => ({ authClient: client }));
const providers = vi.hoisted(() => ({
  init: vi.fn(),
  capture: vi.fn(),
  analytics: vi.fn(() => null),
  speed: vi.fn(() => null),
}));
vi.mock("../analytics/analytics", () => ({
  initializeWebsiteAnalytics: providers.init,
  websiteAnalytics: { capture: providers.capture },
}));
vi.mock("@vercel/analytics/react", () => ({ Analytics: providers.analytics }));
vi.mock("@vercel/speed-insights/react", () => ({
  SpeedInsights: providers.speed,
}));

function open(path: string) {
  window.history.replaceState({}, "", path);
  return render(<App />);
}
function session(role: string, overrides = {}) {
  return {
    data: {
      user: { role, emailVerified: true, suspended: false, ...overrides },
    },
    isPending: false,
    error: null,
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  client.useSession.mockReturnValue({
    data: null,
    isPending: false,
    error: null,
    refetch: vi.fn(),
  });
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});
it.each(["/sign-in", "/admin/deep", "/AFFILIATE/deep", "/%61dmin"])(
  "keeps public providers out of direct %s",
  async (path) => {
    open(path);
    await screen.findByRole("heading", { name: "Sign in" });
    for (const provider of Object.values(providers))
      expect(provider).not.toHaveBeenCalled();
  },
);
it("keeps private content out of an instrumented document on a client transition", async () => {
  open("/");
  await waitFor(() => expect(providers.init).toHaveBeenCalled());
  expect(providers.analytics).toHaveBeenCalled();
  expect(providers.speed).toHaveBeenCalled();
  const captures = providers.capture.mock.calls.length;
  await act(async () => {
    window.history.pushState({}, "", "/sign-in?token=test-reset");
    window.dispatchEvent(new window.PopStateEvent("popstate"));
  });
  expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
  expect(providers.capture.mock.calls).toHaveLength(captures);
});
it.each(["admin", "affiliate"])(
  "provides accessible %s workspace navigation and sign-out",
  async (role) => {
    client.useSession.mockReturnValue(session(role));
    const { container } = open("/" + role);
    const nav = await screen.findByRole("navigation", { name: /workspace/i });
    expect(within(nav).getByRole("link", { name: "Overview" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("main")).toContainElement(
      screen.getByRole("heading", { level: 1 }),
    );
    expect((await axe(container)).violations).toEqual([]);
    client.signOut.mockResolvedValueOnce({ error: null });
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(client.signOut).toHaveBeenCalled());
  },
);
it.each([
  ["customer", {}],
  ["affiliate", {}],
  ["admin", { emailVerified: false }],
  ["admin", { suspended: true }],
  ["admin", { suspended: undefined }],
])(
  "denies an ineligible account access to the admin workspace",
  async (role, overrides) => {
    client.useSession.mockReturnValue(session(String(role), overrides));
    open("/admin");
    expect(
      await screen.findByRole("heading", { name: "Access unavailable" }),
    ).toBeVisible();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  },
);
it("keeps the workspace closed during an auth outage, including when stale session data exists", async () => {
  client.useSession.mockReturnValue({
    ...session("admin"),
    error: { status: 503 },
    refetch: vi.fn(),
  });
  open("/admin");
  expect(await screen.findByRole("alert")).toHaveTextContent(/session/i);
  expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
});
it("keeps the workspace closed while retrying a failed verification with stale data", async () => {
  const refetch = vi.fn();
  const stale = session("admin");
  client.useSession.mockReturnValue({ ...stale, isRefetching: false, refetch });
  const view = open("/admin");
  expect(await screen.findByRole("navigation")).toBeVisible();
  client.useSession.mockReturnValue({
    ...stale,
    error: { status: 503 },
    isRefetching: false,
    refetch,
  });
  view.rerender(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(refetch).toHaveBeenCalledOnce();

  client.useSession.mockReturnValue({
    ...stale,
    error: null,
    isPending: false,
    isRefetching: true,
    refetch,
  });
  view.rerender(<App />);
  expect(await screen.findByText("Checking your session…")).toBeVisible();
  expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: "Administration overview" }),
  ).not.toBeInTheDocument();

  client.useSession.mockReturnValue({
    ...session("admin"),
    isRefetching: false,
    refetch,
  });
  view.rerender(<App />);
  const navigation = await screen.findByRole("navigation", {
    name: "Administration workspace",
  });
  expect(navigation).toBeVisible();
  expect(
    within(navigation).getByRole("link", { name: "Security" }),
  ).toHaveAttribute("href", "/admin/security");
  client.useSession.mockReturnValue({
    ...session("admin"),
    isRefetching: true,
    refetch,
  });
  view.rerender(<App />);
  expect(screen.getByRole("navigation")).toBe(navigation);
});
it("offers a neutral forgot-password confirmation", async () => {
  client.requestPasswordReset.mockResolvedValue({ error: null });
  open("/sign-in");
  fireEvent.click(
    await screen.findByRole("button", { name: "Forgot password?" }),
  );
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "someone@example.test" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
  expect(await screen.findByRole("status")).toHaveTextContent(/if.*account/i);
  expect(client.requestPasswordReset).toHaveBeenCalledWith({
    email: "someone@example.test",
    redirectTo: window.location.origin + "/sign-in",
  });
});
it("exchanges the emailed reset token from memory after removing it from browser history", async () => {
  client.resetPassword.mockResolvedValue({ error: null });
  open("/sign-in#reset=test-reset");
  fireEvent.change(await screen.findByLabelText("New password"), {
    target: { value: "new-password" },
  });
  expect(window.location.search + window.location.hash).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
  await waitFor(() =>
    expect(client.resetPassword).toHaveBeenCalledWith({
      token: "test-reset",
      newPassword: "new-password",
    }),
  );
  expect(await screen.findByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(
    JSON.stringify([window.localStorage, window.sessionStorage]),
  ).not.toContain("test-reset");
});
it("recovers an expired emailed reset link", async () => {
  open("/sign-in?error=INVALID_TOKEN");
  expect(await screen.findByRole("alert")).toHaveTextContent(/expired/i);
  expect(screen.getByRole("button", { name: "Send reset link" })).toBeVisible();
});
it("completes an authenticator challenge before showing the role's workspace", async () => {
  client.signIn.email.mockResolvedValue({
    data: { twoFactorRedirect: true },
    error: null,
  });
  client.twoFactor.verifyTotp.mockImplementation(async () => {
    client.useSession.mockReturnValue(session("admin"));
    return { error: null };
  });
  open("/sign-in");
  fireEvent.change(await screen.findByLabelText("Email"), {
    target: { value: "staff@example.test" },
  });
  fireEvent.change(screen.getByLabelText("Password"), {
    target: { value: "test-password" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  fireEvent.change(await screen.findByLabelText("Authenticator code"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
  expect(
    await screen.findByRole("navigation", { name: /workspace/i }),
  ).toBeVisible();
  expect(client.twoFactor.verifyTotp).toHaveBeenCalledWith({ code: "123456" });
});
it("shows server-reported customer, license and device counts on the admin overview", async () => {
  client.useSession.mockReturnValue(session("admin"));
  const response = { customers: 11, activeLicenses: 12, activeDevices: 13 };
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(response));
  open("/admin");
  const counts = await screen.findByRole("definition", {
    name: "Active licenses",
  });
  expect(counts).toHaveTextContent("12");
  expect(
    screen.getByRole("definition", { name: "Customers" }),
  ).toHaveTextContent("11");
  expect(
    screen.getByRole("definition", { name: "Active devices" }),
  ).toHaveTextContent("13");
});
it("preserves access to the suspended affiliate's own workspace with a visible status", async () => {
  client.useSession.mockReturnValue(session("affiliate", { suspended: true }));
  open("/affiliate");
  expect(await screen.findByText(/membership is suspended/i)).toBeVisible();
});

it("applies the same access-denied boundary when the administrator overview read is refused", async () => {
  client.useSession.mockReturnValue(session("admin"));
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    new Response(null, { status: 403 }),
  );
  open("/admin");
  expect(
    await screen.findByRole("heading", {
      name: "Administrator session unavailable",
    }),
  ).toBeVisible();
  expect(screen.queryByRole("navigation")).toBeNull();
});

it("lets a new invitee register their matching address before discovering an invitation", async () => {
  client.signUp.email.mockResolvedValue({ error: null });
  open("/sign-in");
  fireEvent.click(
    await screen.findByRole("button", { name: "Create an account" }),
  );
  fireEvent.change(screen.getByLabelText("Name"), {
    target: { value: "Member" },
  });
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "invited@example.invalid" },
  });
  fireEvent.change(screen.getByLabelText("New password"), {
    target: { value: "fixture-password" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Register" }));
  expect(await screen.findByRole("status")).toHaveTextContent(/verify/i);
  expect(client.signUp.email).toHaveBeenCalledWith({
    name: "Member",
    email: "invited@example.invalid",
    password: "fixture-password",
  });
});

it.each([false, true])(
  "retries the session without resubmitting accepted credentials (TOTP %s)",
  async (totp) => {
    const refetch = vi
      .fn()
      .mockImplementationOnce(async () => {
        client.useSession.mockReturnValue({
          data: null,
          error: { status: 503 },
          isPending: false,
          refetch,
        });
      })
      .mockImplementationOnce(async () => {
        client.useSession.mockReturnValue(session("affiliate"));
      });
    client.useSession.mockReturnValue({
      data: null,
      error: null,
      isPending: false,
      refetch,
    });
    client.signIn.email.mockResolvedValue({
      data: { twoFactorRedirect: totp },
      error: null,
    });
    client.twoFactor.verifyTotp.mockResolvedValue({ error: null });
    open("/sign-in");
    fireEvent.change(await screen.findByLabelText("Email"), {
      target: { value: "member@example.test" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "test-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    if (totp) {
      fireEvent.change(await screen.findByLabelText("Authenticator code"), {
        target: { value: "123456" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
    }
    expect(await screen.findByRole("alert")).toHaveTextContent(/session/i);
    fireEvent.click(screen.getByRole("button", { name: /retry|try again/i }));
    expect(
      await screen.findByRole("navigation", { name: /workspace/i }),
    ).toBeVisible();
    expect(client.signIn.email).toHaveBeenCalledTimes(1);
    expect(client.twoFactor.verifyTotp).toHaveBeenCalledTimes(totp ? 1 : 0);
  },
);

it("clears a verification fragment before rendering and waits for explicit approval", async () => {
  const token = "v".repeat(43);
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(Response.json({ verified: true }));
  open("/sign-in#verify=" + token);
  expect(window.location.hash + window.location.search).toBe("");
  const action = await screen.findByRole("button", {
    name: "Confirm my email",
  });
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(action);
  await screen.findByText(/email verified/i);
  expect(fetcher).toHaveBeenCalledWith(
    "/v1/auth/confirm-email",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ token }),
    }),
  );
  expect(
    JSON.stringify([
      window.history.state,
      window.sessionStorage,
      window.localStorage,
    ]),
  ).not.toContain(token);
});
