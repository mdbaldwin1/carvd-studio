import { useEffect, useState } from "react";
import { supportRequest } from "../../api/admin";
import { money } from "../../api/affiliates";

const sections = [
  [
    "Commerce failures in the last 24 hours",
    [
      ["recentDeliveryFailures", "Terminal delivery failures"],
      [
        "recentStripePaymentFailures",
        "Stripe asynchronous payment failure receipts",
      ],
      [
        "recentReconciliationFailures",
        "Settlement observations marked for retry",
      ],
    ],
  ],
  [
    "Licensing and recovery",
    [
      ["customers", "Customers"],
      ["totalLicenses", "Licenses"],
      ["activeLicenses", "Active licenses"],
      ["revokedLicenses", "Revoked licenses"],
      ["activeDevices", "Active devices"],
      ["inactiveDevices", "Deactivated devices"],
      ["missingCustomerEmails", "Customers missing email recovery"],
      ["missingLicenseKeys", "Licenses missing key recovery"],
    ],
  ],
  [
    "License delivery",
    [
      ["deliveryPending", "Pending deliveries"],
      ["deliveryHeld", "Held by payment restriction"],
      ["deliveryRetrying", "Pending retries"],
      ["deliveryLeased", "Leased deliveries"],
      ["expiredDeliveryLeases", "Expired leases"],
      ["deliverySent", "Sent deliveries"],
      ["deliveryFailed", "Failed deliveries"],
    ],
  ],
  [
    "Purchases and settlement",
    [
      ["purchases", "Purchases"],
      ["refundedPurchases", "Refunded purchases"],
      ["disputedPurchases", "Disputed purchases"],
      ["stripeEvents", "Committed Stripe events"],
      ["stripePending", "Pending Stripe checkouts"],
      ["stripeFailed", "Failed Stripe checkouts"],
      ["stripeFulfilled", "Fulfilled Stripe checkouts"],
      ["partialRefunds", "Partially refunded Stripe intents"],
      ["openDisputes", "Open Stripe disputes"],
      ["reconciliationPending", "Unprocessed affiliate observations"],
      ["reconciliationRetried", "Previously attempted observations"],
    ],
  ],
  [
    "Affiliate operations",
    [
      ["activeAffiliates", "Active affiliates"],
      ["suspendedAffiliates", "Suspended affiliates"],
      ["outstandingTerms", "Members with outstanding terms"],
      ["pendingReviews", "Referrals awaiting review"],
      ["reservedBatches", "Reserved payout batches"],
      ["recordedBatches", "Recorded payout batches"],
      [
        "unsupportedCommissionRows",
        "Commission entries with unrecognized currencies",
      ],
      ["unsupportedPayoutRows", "Payout batches with unrecognized currencies"],
    ],
  ],
] as const;
interface CurrencyBalance {
  currency: string;
  minorUnitDigits: number;
  pendingMinor: string;
  approvedMinor: string;
  reservedMinor: string;
  dueMinor: string;
  dueMembers: string;
  paidMinor: string;
}
type Measure = (typeof sections)[number][1][number][0];
type Summary = Partial<Record<Measure, number | string>> & {
  balances?: CurrencyBalance[];
};
function recoveryCoverage(summary: Summary) {
  if (
    summary.missingCustomerEmails == null ||
    summary.missingLicenseKeys == null
  )
    return "Recovery coverage unavailable.";
  if (
    String(summary.missingCustomerEmails) !== "0" ||
    String(summary.missingLicenseKeys) !== "0"
  )
    return "Recovery data is incomplete.";
  if (summary.customers == null || summary.totalLicenses == null)
    return "Recovery coverage unavailable.";
  if (
    String(summary.customers) === "0" &&
    String(summary.totalLicenses) === "0"
  )
    return "No customer or license records to verify.";
  return "All customer and license records have recovery copies.";
}

export default function AdminDashboardPage() {
  const [summary, setSummary] = useState<Summary>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    supportRequest<Summary>("/v1/admin/summary", { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setSummary(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, []);
  return (
    <>
      <h1>Administration overview</h1>
      {failed ? (
        <p role="alert">The support summary could not be loaded.</p>
      ) : summary ? (
        <>
          {sections.map(([title, measures]) => (
            <section key={title} className="my-6">
              <h2>{title}</h2>
              {title === "Licensing and recovery" && (
                <>
                  <p>{recoveryCoverage(summary)}</p>
                  <p>
                    Before migration, confirm a successful restricted manifest
                    replay with zero mismatches.
                  </p>
                </>
              )}
              <dl className="workspace-metrics">
                {measures.map(([key, label]) => (
                  <div key={key} className="rounded border p-3">
                    <dt id={key}>{label}</dt>
                    <dd aria-labelledby={key}>
                      {summary[key] ?? "Unavailable"}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
          <section>
            <h2>Commissions and payouts by currency</h2>
            {summary.balances?.length ? (
              <>
                <p>
                  Due is the sum of positive approved balances after each
                  member’s reservations. A member’s debt affects only their own
                  balance. Net approved includes reserves until the external
                  payment is recorded.
                </p>
                <div className="overflow-x-auto">
                  <table>
                    <caption className="sr-only">
                      Affiliate balances by currency
                    </caption>
                    <thead>
                      <tr>
                        {[
                          "Currency",
                          "Pending",
                          "Net approved",
                          "Due",
                          "Reserved",
                          "Paid",
                          "Members due",
                        ].map((label) => (
                          <th key={label} scope="col">
                            {label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {summary.balances.map((balance) => (
                        <tr key={balance.currency}>
                          <th scope="row">{balance.currency}</th>
                          {(
                            [
                              "pendingMinor",
                              "approvedMinor",
                              "dueMinor",
                              "reservedMinor",
                              "paidMinor",
                            ] as const
                          ).map((field) => (
                            <td className="px-3" key={field}>
                              {balance[field] == null
                                ? "Unavailable"
                                : money(
                                    balance[field],
                                    balance.currency,
                                    balance.minorUnitDigits,
                                  )}
                            </td>
                          ))}
                          <td className="px-3">
                            {balance.dueMembers ?? "Unavailable"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <p>
                {summary.balances
                  ? "No commission or payout balances."
                  : "Balances unavailable."}
              </p>
            )}
          </section>
        </>
      ) : (
        <p role="status">Loading support summary…</p>
      )}
    </>
  );
}
