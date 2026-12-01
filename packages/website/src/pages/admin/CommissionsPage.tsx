import AttributionEvidence from "../../components/admin/AttributionEvidence";
import { Link, useParams } from "react-router-dom";
import {
  money,
  type MemberDetail,
  type ReservedBatch,
  type LedgerItem,
} from "../../api/affiliates";
import {
  AffiliateCommands,
  CommandForm,
} from "../../components/admin/AffiliateCommands";
import {
  ReadState,
  RecordFields,
  useSupportRead,
  when,
} from "../../components/admin/SupportRecords";
import { MemberDirectory } from "./AffiliatesPage";
import {
  BalanceFields,
  PageControls,
  useCursors,
} from "../affiliate/AffiliateHistory";
type MemberPath = `/v1/admin/affiliates/${string}`;
function Batch({
  batch,
  path,
  subject,
  digits,
}: {
  batch: ReservedBatch;
  path: MemberPath;
  subject: string;
  digits?: number;
}) {
  const amount = money(batch.amountMinor, batch.currency, digits);
  return (
    <section className="support-section">
      <h3>Reserved {batch.currency} payout</h3>
      <RecordFields
        fields={[
          ["Batch ID", batch.batchId],
          ["Reserved amount", amount],
          ["Exact minor units", batch.amountMinor],
          ["Selected ledger entries", batch.entryIds.join(", ")],
        ]}
      />
      <p>
        Use this batch for one external transfer of {amount} to {subject}. Check
        the external payment system first if the transfer status is uncertain.
      </p>
      <CommandForm
        label="Record external payout"
        path={`${path}/payout`}
        subject={subject}
        description={
          "Confirm the external transfer of " +
          amount +
          " has already been made for this batch."
        }
        values={(fields) => ({
          batchId: batch.batchId,
          currency: batch.currency,
          expectedMinor: batch.amountMinor,
          paidOn: String(fields.get("paidOn")),
          method: String(fields.get("method")),
          reference: String(fields.get("reference")),
        })}
      >
        <label>
          External payment date
          <input name="paidOn" type="date" required />
        </label>
        <label>
          Payment method
          <select required name="method" defaultValue="">
            <option value="">Choose method</option>
            {["bank_transfer", "check", "payment_service", "other"].map(
              (option) => (
                <option key={option} value={option}>
                  {option.replace(/_/g, " ")}
                </option>
              ),
            )}
          </select>
        </label>
        <label>
          External reference
          <input
            name="reference"
            required
            pattern={"batch-[a-zA-Z0-9_\\-]{1,48}"}
            maxLength={54}
            placeholder="batch-…"
            aria-describedby={"reference-" + batch.batchId}
          />
        </label>
        <p id={"reference-" + batch.batchId}>
          Use a non-sensitive batch reference beginning with batch-.
        </p>
      </CommandForm>
      <CommandForm
        label="Abandon unsent batch"
        path={`${path}/payout-reservations/abandon`}
        subject={subject}
        description={
          "Confirm no external transfer of " +
          amount +
          " was sent for this batch. This releases the selected entries."
        }
        values={{ batchId: batch.batchId, currency: batch.currency }}
      />
    </section>
  );
}
function Evidence({ entry, digits }: { entry: LedgerItem; digits?: number }) {
  const attribution = entry.attribution;
  return (
    <li>
      <h3>{entry.kind.replace(/_/g, " ")}</h3>
      <RecordFields
        fields={[
          ["Entry ID", entry.id],
          ["Recorded", when(entry.occurredAt)],
          ["Amount", money(entry.amountMinor, entry.currency, digits)],
          ["Status", entry.status],
          ["Matures", when(entry.maturesAt)],
          ["Purchase ID", entry.purchaseId],
          ["Source", entry.source?.category],
          ["Source reference", entry.source?.resource],
          ["Source event", entry.source?.eventId],
          ["Refund references", entry.source?.refundIds?.join(", ")],
          ["Correction reason", entry.reason?.replace(/_/g, " ")],
          ["External reference", entry.reference],
          ["Payment date", entry.paidOn],
          ["Method", entry.method?.replace(/_/g, " ")],
        ]}
      />
      {attribution && (
        <AttributionEvidence attribution={attribution} digits={digits} />
      )}
    </li>
  );
}
function Ledger({ id, revision }: { id: string; revision: number }) {
  const pages = useCursors(),
    path: MemberPath = `/v1/admin/affiliates/${encodeURIComponent(id)}`;
  const query = useSupportRead<MemberDetail>(
    pages.cursor ? `${path}?cursor=${encodeURIComponent(pages.cursor)}` : path,
    undefined,
    revision,
  );
  if (!query.data) return <ReadState {...query} />;
  const detail = query.data,
    subject = "Affiliate " + id;
  return (
    <>
      <p>{subject}</p>
      <Link to={"/admin/affiliates/" + id}>Membership details</Link>
      <section className="support-section">
        <h2>Balances and external payouts</h2>
        <p>
          Reserve the approved entries for one currency before making its
          external payment.
        </p>
        {detail.balances.length ? (
          <ul className="support-records">
            {detail.balances.map((balance) => (
              <li key={balance.currency}>
                <h3>{balance.currency}</h3>
                <BalanceFields balance={balance} />
                <div className="support-buttons">
                  <CommandForm
                    label={"Approve matured " + balance.currency + " entries"}
                    path={`${path}/approve`}
                    subject={subject}
                    description="Approve eligible entries that have reached maturity."
                    values={{ currency: balance.currency }}
                  />
                  {BigInt(balance.approvedMinor) > 0n &&
                    !detail.reservedBatches.some(
                      (batch) => batch.currency === balance.currency,
                    ) && (
                      <CommandForm
                        label={"Reserve " + balance.currency + " payout"}
                        path={`${path}/payout-reservations`}
                        subject={subject}
                        description={
                          "Reserve the approved entries for " +
                          money(
                            balance.approvedMinor,
                            balance.currency,
                            balance.minorUnitDigits,
                          ) +
                          ". Wait for the reserved batch before sending the external transfer."
                        }
                        values={{
                          currency: balance.currency,
                          expectedMinor: String(balance.approvedMinor),
                        }}
                      />
                    )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p>No commission balances.</p>
        )}
        {detail.reservedBatches.map((batch) => (
          <Batch
            key={batch.batchId}
            batch={batch}
            path={path}
            subject={subject}
            digits={
              detail.balances.find(
                (balance) => balance.currency === batch.currency,
              )?.minorUnitDigits
            }
          />
        ))}
      </section>
      <section className="support-section">
        <h2>Self-referral review</h2>
        {detail.selfReferralReviews.length ? (
          <ul className="support-records">
            {detail.selfReferralReviews.map((review) => (
              <li key={review.purchaseId}>
                <p>
                  {review.currency} · Purchase {review.purchaseId}
                </p>
                <Link to={"/admin/customers/" + review.customerId}>
                  Inspect purchase evidence
                </Link>
                <div className="support-buttons">
                  {(["approve", "decline"] as const).map((decision) => (
                    <CommandForm
                      key={decision}
                      label={
                        decision === "approve"
                          ? "Approve referral"
                          : "Decline referral"
                      }
                      path={`${path}/review`}
                      subject={subject}
                      values={{ purchaseId: review.purchaseId, decision }}
                    />
                  ))}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p>No referrals awaiting review.</p>
        )}
      </section>
      <section className="support-section">
        <h2>Commission correction</h2>
        <p>Append a signed correction in the purchase currency.</p>
        <CommandForm
          label="Add correcting entry"
          path={`${path}/adjust`}
          subject={subject}
          values={(fields) => ({
            currency: String(fields.get("currency")).toUpperCase(),
            amountMinor: String(fields.get("amountMinor")),
            reason: String(fields.get("reason")),
          })}
        >
          <label>
            Currency
            <input
              required
              name="currency"
              maxLength={3}
              pattern="[A-Za-z]{3}"
              placeholder="USD"
            />
          </label>
          <label>
            Signed amount (minor units)
            <input
              required
              name="amountMinor"
              pattern="-?[1-9][0-9]{0,14}"
              maxLength={16}
            />
          </label>
          <label>
            Correction reason
            <select required name="reason" defaultValue="">
              <option value="">Choose reason</option>
              {[
                "rounding_correction",
                "sale_correction",
                "payout_correction",
                "contract_correction",
              ].map((option) => (
                <option key={option} value={option}>
                  {option.replace(/_/g, " ")}
                </option>
              ))}
            </select>
          </label>
        </CommandForm>
      </section>
      <section className="support-section">
        <h2>Immutable ledger</h2>
        {detail.ledger.length ? (
          <ul className="support-records">
            {detail.ledger.map((entry) => (
              <Evidence
                key={entry.id}
                entry={entry}
                digits={
                  detail.balances.find(
                    (balance) => balance.currency === entry.currency,
                  )?.minorUnitDigits
                }
              />
            ))}
          </ul>
        ) : (
          <p>No ledger entries.</p>
        )}
        <PageControls
          {...pages}
          next={
            detail.nextCursor
              ? () => pages.advance(detail.nextCursor!)
              : undefined
          }
        />
      </section>
    </>
  );
}
export default function CommissionsPage() {
  const { id } = useParams();
  return (
    <>
      {id && <Link to="/admin/commissions">All commission accounts</Link>}
      <h1>Commissions</h1>
      {id ? (
        <AffiliateCommands key={id}>
          {(revision) => <Ledger id={id} revision={revision} />}
        </AffiliateCommands>
      ) : (
        <MemberDirectory commissions />
      )}
    </>
  );
}
