import { useEffect, useState } from "react";
import { apiRequest, ApiError } from "./request";
import type { Page } from "./admin";
export interface Program {
  agreementVersion: string;
  agreement: string;
  disclosure: string;
  holdDays: number;
  rateBps: number;
  attributionWindowDays: number;
  referralCode: string | null;
  complimentaryLicenseId: string | null;
}
export interface Invitation {
  id: string;
  version: string;
  agreement: string;
  disclosure: string;
  claimToken: string;
}
export type Minor = string | number;
export interface Balance {
  currency: string;
  minorUnitDigits?: number;
  pendingMinor: Minor;
  approvedMinor: Minor;
  paidMinor: Minor;
}
export interface HistoryItem {
  id: string;
  kind: string;
  occurredAt: string;
  currency: string;
  amountMinor: Minor;
  status: string;
  paidOn?: string | null;
  method?: string | null;
}
export interface History extends Page<HistoryItem> {
  balances: Balance[];
}
export interface Member {
  id: string;
  code: string | null;
  suspended: boolean;
  version: string;
}
export interface LedgerItem extends HistoryItem {
  purchaseId: string | null;
  source: {
    category: string;
    resource: string;
    eventId?: string;
    refundIds?: string[];
  } | null;
  reason: string | null;
  reference: string | null;
  maturesAt: string;
  attribution: {
    version: string;
    evidence: string;
    details: {
      tokenId?: string;
      issuedAt?: string;
      expiresAt?: string;
      couponId?: string;
      boundAt?: string;
    } | null;
    currency: string;
    netMinor: Minor;
    totalMinor: Minor;
    basis: string;
    rateBps: number;
    windowDays: number;
    holdDays: number;
    eligibility: string;
  } | null;
}
export interface ReservedBatch {
  batchId: string;
  currency: string;
  amountMinor: string;
  entryIds: string[];
}
export interface MemberDetail extends History {
  suspended: boolean;
  offeredVersion: string | null;
  program: Program;
  note: string | null;
  customerId: string | null;
  selfReferralReviews: {
    purchaseId: string;
    customerId: string;
    currency: string;
  }[];
  reservedBatches: ReservedBatch[];
  ledger: LedgerItem[];
}
// Amounts can exceed Number.MAX_SAFE_INTEGER. Insert the server's decimal point
// after grouping the integer portion; never recalculate earnings in the browser.
export function money(amount: Minor, currency: string, digits?: number) {
  const value = BigInt(amount),
    negative = value < 0n,
    raw = (negative ? -value : value).toString();
  if (
    digits === undefined ||
    !Number.isInteger(digits) ||
    digits < 0 ||
    digits > 3
  )
    return currency + " " + value.toLocaleString("en-US") + " minor units";
  const padded = raw.padStart(digits + 1, "0"),
    whole = digits ? padded.slice(0, -digits) : padded;
  return (
    currency +
    " " +
    (negative ? "−" : "") +
    BigInt(whole).toLocaleString("en-US") +
    (digits ? "." + padded.slice(-digits) : "")
  );
}
export const memberAccessDenied = "carvd:affiliate-access-denied";
export async function memberRequest<T>(
  path: `/v1/affiliate/${string}`,
  options: RequestInit,
) {
  try {
    return await apiRequest<T>(path, options);
  } catch (error) {
    if (
      !options.signal?.aborted &&
      error instanceof ApiError &&
      (error.status === 401 || error.status === 403)
    ) {
      const recheck = error.status === 403 && path === "/v1/affiliate/claim";
      window.dispatchEvent(
        new window.CustomEvent(memberAccessDenied, {
          detail: recheck ? "recheck" : "denied",
        }),
      );
    }
    throw error;
  }
}
export function useMemberRead<T>(
  path: `/v1/affiliate/${string}`,
  revision = 0,
) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    path: string;
    revision: number;
    attempt: number;
    data?: T;
    error?: string;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    const key = { path, revision, attempt };
    memberRequest<T>(path, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setResult({ ...key, data });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setResult({ ...key, error: "Unable to load this record. Try again." });
      });
    return () => controller.abort();
  }, [path, revision, attempt]);
  const current =
    result?.path === path &&
    result.revision === revision &&
    result.attempt === attempt
      ? result
      : undefined;
  return {
    data: current?.data,
    error: current?.error,
    retry: () => setAttempt((n) => n + 1),
  };
}
