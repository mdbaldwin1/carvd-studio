import { ApiError, apiRequest } from "./request";

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
export interface Customer {
  id: string;
  displayName: string;
  createdAt: string;
}
export type Provider = "lemonsqueezy" | "stripe" | "manual";
export interface Search {
  email?: string;
  customerId?: string;
  provider?: Provider;
  providerOrderId?: string;
  licenseSuffix?: string;
}
export interface License {
  id: string;
  customerId: string;
  entitlementId: string;
  keyLastFour: string | null;
  activationLimit: number;
  status: "active" | "disabled" | "revoked";
  source: Provider;
  replacedByLicenseId: string | null;
  createdAt: string;
}
export interface Purchase {
  refund: {
    state: "none" | "partial" | "full";
    amountMinor: string;
    currency: string;
    currencyExponent?: number;
  } | null;
  affiliateAttribution?:
    | (NonNullable<import("./affiliates").LedgerItem["attribution"]> & {
        affiliateId: string;
        currencyExponent: number;
      })
    | null;
  id: string;
  planId: string;
  provider: Provider;
  providerOrderId: string;
  status: string;
  purchasedAt: string;
  refundedAt: string | null;
}
export interface Entitlement {
  id: string;
  code: string;
  status: string;
  sourceType: string;
  sourceId: string;
  startsAt: string | null;
  endsAt: string | null;
}
export interface Device {
  id: string;
  licenseId: string;
  deviceName: string;
  activatedAt: string;
  deactivatedAt: string | null;
}
export interface CertificateIssuance {
  id: string;
  activationId: string;
  licenseId: string;
  issuedAt: string;
}
export interface AuditEvent {
  id: string;
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  requestId: string;
  createdAt: string;
  metadata: {
    activationLimit?: number;
    licenseId?: string;
    successorLicenseId?: string;
    offlineCertificatesRemainValid?: boolean;
  };
}
export type SupportPath = `/v1/admin/${string}`;

export const accessDeniedEvent = "carvd:admin-access-denied";
export async function supportRequest<T>(
  path: SupportPath,
  options: RequestInit,
  sensitive = false,
) {
  try {
    return await apiRequest<T>(path, options);
  } catch (error) {
    if (
      !options.signal?.aborted &&
      error instanceof ApiError &&
      (error.status === 401 ||
        (error.status === 403 && !(sensitive && error.requiresRecentTotp)))
    )
      window.dispatchEvent(new window.Event(accessDeniedEvent));
    throw error;
  }
}

export function errorMessage(error: unknown, command = false) {
  const status = error instanceof ApiError ? error.status : 0;
  switch (status) {
    case 400:
      return "Check the entered values and try again.";
    case 401:
      return "Your session has expired. Sign in again.";
    case 403:
      return command
        ? "This action requires administrator access and recent verification. Sign out and sign in again with your authenticator."
        : "Administrator access is required.";
    case 404:
      return "This record or its recovery data is unavailable.";
    case 409:
      return "This request conflicts with the current record or has already been used. Close this dialog and review the latest activity.";
    case 429:
      return "Too many requests. Wait a minute before trying again.";
    default:
      return command
        ? "The result could not be confirmed. Retry this request or check the audit activity."
        : "The records could not be loaded. Please try again.";
  }
}
