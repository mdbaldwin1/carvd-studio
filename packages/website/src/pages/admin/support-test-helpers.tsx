import { render, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, afterEach, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { Suspense } from "react";
import WorkspaceRoutes from "../../auth/WorkspaceRoutes";

export const cid = "00000000-0000-4000-8000-000000000001";
export const lid = "00000000-0000-4000-8000-000000000002";
export const did = "00000000-0000-4000-8000-000000000003";
export const date = "2026-01-01T00:00:00Z";
export const customer = {
  id: cid,
  displayName: "Workshop member",
  createdAt: date,
};
export const license = {
  id: lid,
  customerId: cid,
  entitlementId: cid,
  keyLastFour: "9XZ1",
  activationLimit: 2,
  status: "active",
  source: "manual",
  createdAt: date,
  replacedByLicenseId: null,
};
export const device = {
  id: did,
  licenseId: lid,
  deviceName: "Shop tablet",
  activatedAt: date,
  deactivatedAt: null,
};
export const audit = {
  id: did,
  actorId: "staff-id",
  targetId: lid,
  targetType: "license",
  requestId: "request-id",
  action: "license.limit",
  createdAt: date,
  metadata: { activationLimit: 2 },
};
export function page(items: unknown[], nextCursor: string | null = null) {
  return { items, nextCursor };
}
const signOut = vi.hoisted(() => vi.fn());
const identity = vi.hoisted(() => ({ actor: "staff", session: "first" }));
vi.mock("../../auth/auth-client", () => ({
  authClient: {
    useSession: () => ({
      data: {
        session: { id: identity.session },
        user: {
          id: identity.actor,
          role: "admin",
          emailVerified: true,
          suspended: false,
        },
      },
      isPending: false,
      error: null,
    }),
    signOut,
  },
}));
export const fetchMock =
  vi.fn<(path: string, options: RequestInit) => Promise<Response>>();
export const response = (value: unknown) => Response.json(value);
export function fixture(path: string) {
  const url = new URL(path, "http://localhost");
  const section = url.pathname.split("/").pop();
  if (section === cid) return customer;
  if (section === "customers" || section === "search") return page([customer]);
  if (section === "licenses") return page([license]);
  if (section === "certificates") return page([]);
  if (section === "devices") return page([device]);
  if (section === "audit") return page([audit]);
  if (section === "entitlements")
    return page([
      {
        id: cid,
        code: "desktop.perpetual",
        status: "active",
        sourceType: "purchase",
        sourceId: cid,
        startsAt: date,
        endsAt: null,
      },
    ]);
  if (section === "purchases")
    return page([
      {
        id: lid,
        planId: cid,
        provider: "lemonsqueezy",
        providerOrderId: "Order-315",
        status: "refunded",
        purchasedAt: date,
        refundedAt: date,
      },
    ]);
  throw new Error("Unexpected support fixture request");
}
beforeEach(() => {
  identity.actor = "staff";
  identity.session = "first";
  signOut.mockReset();
  fetchMock
    .mockReset()
    .mockImplementation(async (path) => response(fixture(path)));
  vi.stubGlobal("fetch", fetchMock);
  // jsdom does not implement native modal focus trapping or showModal.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
export function open(path: string) {
  const tree = () => (
    <MemoryRouter initialEntries={[path]}>
      <Suspense>
        <WorkspaceRoutes />
      </Suspense>
    </MemoryRouter>
  );
  const view = render(tree());
  return { ...view, refreshSession: () => view.rerender(tree()) };
}
export async function dialogFor(action: string) {
  fireEvent.click(await screen.findByRole("button", { name: action }));
  return within(await screen.findByRole("dialog", { name: action }));
}
export function confirm(dialog: ReturnType<typeof within>) {
  fireEvent.click(dialog.getByRole("button", { name: "Confirm" }));
}

export { signOut, identity };
