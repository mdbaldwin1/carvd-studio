import { expect } from "vitest";
import { fireEvent, screen, within, waitFor } from "@testing-library/react";
import {
  cid,
  lid,
  did,
  date,
  fetchMock,
  page,
  response,
} from "./support-test-helpers";
export const member = {
  id: cid,
  code: "workshop",
  suspended: false,
  version: "1",
};
export const detail = {
  suspended: false,
  offeredVersion: "future-version",
  note: "agreement_follow_up",
  customerId: null,
  program: {
    agreementVersion: "1",
    agreement: "Historical agreement",
    disclosure: "Disclosure",
    rateBps: 3000,
    holdDays: 30,
    attributionWindowDays: 30,
    referralCode: "workshop",
    complimentaryLicenseId: null,
  },
  items: [],
  ledger: [
    {
      id: lid,
      kind: "earned",
      purchaseId: did,
      amountMinor: 325,
      currency: "USD",
      occurredAt: date,
      maturesAt: date,
      status: "approved",
      source: {
        category: "sale",
        resource: "purchase-source",
        eventId: "event-evidence",
      },
      attribution: {
        version: "1",
        evidence: "click",
        details: { tokenId: "attribution-id" },
        rateBps: 3000,
        basis: "net",
        currency: "USD",
        netMinor: "1000",
        totalMinor: "1200",
        windowDays: 30,
        holdDays: 30,
        eligibility: "eligible",
      },
    },
  ],
  selfReferralReviews: [{ customerId: cid, purchaseId: did, currency: "USD" }],
  balances: [
    {
      currency: "USD",
      minorUnitDigits: 2,
      pendingMinor: 400,
      approvedMinor: "90071992547409931",
      paidMinor: 3,
    },
    {
      currency: "JPY",
      minorUnitDigits: 0,
      pendingMinor: 0,
      approvedMinor: 200,
      paidMinor: 0,
    },
  ],
  reservedBatches: [] as {
    batchId: string;
    amountMinor: string;
    currency: string;
    entryIds: string[];
  }[],
  nextCursor: null,
};
export function serve(data = detail) {
  fetchMock.mockImplementation(async (path, opts) =>
    opts.method === "POST"
      ? response(
          path.endsWith("invitations")
            ? { invitationId: cid }
            : { resultId: did },
        )
      : response(path.endsWith("/affiliates") ? page([member]) : data),
  );
}
export const field = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
export async function submit(
  label: string,
  path: string,
  body: Record<string, unknown>,
) {
  fireEvent.click(await screen.findByRole("button", { name: label }));
  const dialog = within(await screen.findByRole("dialog", { name: label }));
  expect(
    fetchMock.mock.calls.filter(([, o]) => o.method === "POST"),
  ).toHaveLength(0);
  fireEvent.click(dialog.getByRole("button", { name: "Confirm" }));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      "/v1/admin/" + path,
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "Idempotency-Key": expect.any(String),
        }),
        body: expect.any(String),
      }),
    ),
  );
  const request = fetchMock.mock.calls.find(([, o]) => o.method === "POST")![1];
  expect(JSON.parse(String(request.body))).toEqual({ confirm: true, ...body });
}
