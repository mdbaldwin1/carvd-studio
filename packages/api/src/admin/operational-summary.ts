import { sql } from "drizzle-orm";
import {
  currencyExponent,
  settlementCurrencies,
} from "../affiliates/commission.service";
import { exactInteger } from "../database/exact-integer";
import type { Database } from "../database/database.provider";
import { heldByStripe } from "../delivery/delivery-restrictions";

// Read one consistent snapshot. Each subquery emits one row regardless of customer,
// event or job count. Free-form dimensions (including event types) are never selected.
export function operationalSummary(db: Database) {
  return db.transaction(
    async (tx) => {
      const supported = sql`string_to_array(${settlementCurrencies.join(",")}, ',')`;
      const since = sql`now() - interval '24 hours'`;
      const counts = await tx.execute<Record<string, string>>(sql`select * from
      (select count(*) as customers, count(*) filter (where s.customer_id is null) as "missingCustomerEmails"
        from customers c left join customer_secrets s on s.customer_id=c.id) customer_counts
      cross join (select count(*) as purchases, count(*) filter (where status='refunded') as "refundedPurchases",
        count(*) filter (where status='disputed') as "disputedPurchases" from purchases) purchase_counts
      cross join (select count(*) as "totalLicenses", count(*) filter (where status='active') as "activeLicenses",
        count(*) filter (where status='revoked') as "revokedLicenses",
        count(*) filter (where s.license_id is null) as "missingLicenseKeys"
        from licenses l left join license_secrets s on s.license_id=l.id) license_counts
      cross join (select count(*) filter (where deactivated_at is null) as "activeDevices",
        count(*) filter (where deactivated_at is not null) as "inactiveDevices" from activations) device_counts
      cross join (select count(*) filter (where o.status='pending' and not (${heldByStripe})) as "deliveryPending",
        count(*) filter (where o.status='pending' and o.attempts>0 and not (${heldByStripe})) as "deliveryRetrying",
        count(*) filter (where o.status in ('pending','leased') and ${heldByStripe}) as "deliveryHeld",
        count(*) filter (where o.status='leased' and not (${heldByStripe})) as "deliveryLeased",
        count(*) filter (where o.status='leased' and o.available_at<=now() and not (${heldByStripe})) as "expiredDeliveryLeases",
        count(*) filter (where o.status='sent') as "deliverySent",
        count(*) filter (where o.status='failed') as "deliveryFailed",
        count(*) filter (where o.status='failed' and o.finished_at between ${since} and now()) as "recentDeliveryFailures"
        from delivery_outbox o join licenses on licenses.id=o.license_id) delivery_counts
      cross join (select count(*) as "stripeEvents", count(*) filter (
        where event_type='checkout.session.async_payment_failed' and processed_at between ${since} and now()
      ) as "recentStripePaymentFailures" from provider_events where provider='stripe' and processed_at is not null) event_counts
      cross join (select count(*) filter (where status='pending') as "stripePending",
        count(*) filter (where status='failed') as "stripeFailed",
        count(*) filter (where status='fulfilled') as "stripeFulfilled",
        count(*) filter (where refunded_amount>0 and fully_refunded_at is null) as "partialRefunds"
        from stripe_purchase_intents) intent_counts
      cross join (select count(*) as "openDisputes" from stripe_disputes where state='open') dispute_counts
      cross join (select count(*) filter (where processed_at is null) as "reconciliationPending",
        count(*) filter (where processed_at is null and last_attempt_at is not null) as "reconciliationRetried",
        count(*) filter (where last_attempt_at between ${since} and now()) as "recentReconciliationFailures"
        from affiliate_settlement_jobs) reconciliation_counts
      cross join (select count(*) filter (where p.role='affiliate' and not p.suspended and u.email_verified) as "activeAffiliates",
        count(*) filter (where p.suspended) as "suspendedAffiliates",
        count(*) filter (where m.offered_version is not null and m.offered_version<>m.version) as "outstandingTerms"
        from affiliate_members m join auth_users u on u.id=m.user_id left join app_profiles p on p.user_id=m.user_id) member_counts
      cross join (select count(*) as "pendingReviews" from affiliate_sales s where eligibility='self_review'
        and not exists (select 1 from affiliate_reviews r where r.purchase_id=s.purchase_id)) review_counts
      cross join (select count(*) filter (where state='reserved') as "reservedBatches",
        count(*) filter (where state='recorded') as "recordedBatches",
        count(*) filter (where not (currency=any(${supported}))) as "unsupportedPayoutRows" from affiliate_payout_batches) payout_counts
      cross join (select count(*) as "unsupportedCommissionRows" from affiliate_entries where not (currency=any(${supported}))) currency_counts`);
      const balances = await tx.execute<{
        currency: string;
        pendingMinor: string;
        approvedMinor: string;
        paidMinor: string;
        reservedMinor: string;
        dueMinor: string;
        dueMembers: string;
      }>(sql`with ledger as (
      select e.affiliate_id,e.currency,
        sum(e.amount) filter (where e.kind<>'payout' and approval.entry_id is null) as pending,
        sum(e.amount) filter (where approval.entry_id is not null and allocation.entry_id is null) as approved,
        sum(-e.amount::numeric) filter (where e.kind='payout') as paid
      from affiliate_entries e left join affiliate_approvals approval on approval.entry_id=e.id
      left join affiliate_allocations allocation on allocation.entry_id=e.id
      where e.currency=any(${supported}) group by e.affiliate_id,e.currency
    ), reserves as (
      select affiliate_id,currency,sum(amount) as reserved from affiliate_payout_batches
      where state='reserved' and currency=any(${supported}) group by affiliate_id,currency
    ), member_balances as (
      select currency,pending,approved,paid,reserved,greatest(coalesce(approved,0)-coalesce(reserved,0),0) as due
      from ledger full join reserves using(affiliate_id,currency)
    ) select currency,coalesce(sum(pending),0)::text as "pendingMinor",coalesce(sum(approved),0)::text as "approvedMinor",
      coalesce(sum(paid),0)::text as "paidMinor",coalesce(sum(reserved),0)::text as "reservedMinor",
      sum(due)::text as "dueMinor",(count(*) filter (where due>0))::text as "dueMembers"
      from member_balances group by currency order by currency`);
      return {
        ...Object.fromEntries(
          Object.entries(counts.rows[0]!).map(([key, value]) => [
            key,
            exactInteger(value),
          ]),
        ),
        balances: balances.rows.map((row) => ({
          ...row,
          minorUnitDigits: currencyExponent(row.currency),
        })),
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
