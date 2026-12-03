import { render } from "@testing-library/react";
import { beforeEach, afterEach, vi } from "vitest";
import { Suspense } from "react";
import { MemoryRouter } from "react-router-dom";
import WorkspaceRoutes from "../../auth/WorkspaceRoutes";
const auth = vi.hoisted(() => ({
  role: "affiliate",
  suspended: false,
  refetch: vi.fn(),
}));
vi.mock("../../auth/auth-client", () => ({
  authClient: {
    useSession: () => ({
      data: {
        session: { id: "session" },
        user: {
          id: "member",
          role: auth.role,
          emailVerified: true,
          suspended: auth.suspended,
        },
      },
      refetch: auth.refetch,
    }),
    signOut: vi.fn(),
  },
}));
export const fetcher =
  vi.fn<(path: string, options: RequestInit) => Promise<Response>>();
export const program = {
  agreementVersion: "1",
  agreement: "Current agreement",
  disclosure: "Disclose paid recommendations.",
  holdDays: 30,
  rateBps: 3000,
  attributionWindowDays: 30,
  referralCode: "shop-code",
  complimentaryLicenseId: "my-license",
};
export const invitation = {
  id: "invite-id",
  version: "2",
  agreement: "Revised program agreement",
  disclosure: "Revised disclosure",
  claimToken: "transient-claim",
};
export const history = {
  balances: [
    {
      currency: "USD",
      minorUnitDigits: 2,
      pendingMinor: "90071992547409931",
      approvedMinor: 750,
      paidMinor: 325,
    },
  ],
  items: [
    {
      id: "one",
      kind: "sale",
      amountMinor: 200,
      occurredAt: "2026-10-01",
      currency: "USD",
      status: "pending",
      email: "buyer@example.invalid",
    },
    {
      id: "two",
      kind: "adjustment",
      amountMinor: -75,
      occurredAt: "2026-11-01",
      currency: "USD",
      status: "approved",
      fraudReason: "private-signal",
    },
    {
      id: "three",
      kind: "payout",
      amountMinor: -325,
      occurredAt: "2026-10-03",
      currency: "USD",
      status: "paid",
      paidOn: "2026-10-02",
      method: "bank_transfer",
      reference: "batch-secret",
    },
  ],
  nextCursor: null,
};
beforeEach(() => {
  auth.role = "affiliate";
  auth.suspended = false;
  auth.refetch.mockReset();
  fetcher
    .mockReset()
    .mockImplementation(async (path) =>
      Response.json(
        path.endsWith("invitation")
          ? { invitation }
          : path.endsWith("program")
            ? program
            : history,
      ),
    );
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => vi.unstubAllGlobals());
export function open(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Suspense>
        <WorkspaceRoutes />
      </Suspense>
    </MemoryRouter>,
  );
}
export { auth };
