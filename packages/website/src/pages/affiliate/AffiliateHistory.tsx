import { useState } from "react";
import {
  money,
  useMemberRead,
  type History,
  type Balance,
} from "../../api/affiliates";
import {
  ReadState,
  RecordFields,
  when,
} from "../../components/admin/SupportRecords";
import { Button } from "../../components/ui/button";
export function BalanceFields({ balance }: { balance: Balance }) {
  return (
    <RecordFields
      fields={[
        [
          "Pending",
          money(
            balance.pendingMinor,
            balance.currency,
            balance.minorUnitDigits,
          ),
        ],
        [
          "Approved",
          money(
            balance.approvedMinor,
            balance.currency,
            balance.minorUnitDigits,
          ),
        ],
        [
          "Paid",
          money(balance.paidMinor, balance.currency, balance.minorUnitDigits),
        ],
      ]}
    />
  );
}
export function PageControls({
  page,
  previous,
  next,
}: {
  page: number;
  previous: () => void;
  next?: () => void;
}) {
  if (page === 1 && !next) return null;
  return (
    <div className="support-buttons">
      <Button variant="outline" disabled={page === 1} onClick={previous}>
        Previous page
      </Button>
      <span>Page {page}</span>
      <Button variant="outline" disabled={!next} onClick={next}>
        Next page
      </Button>
    </div>
  );
}
export function useCursors() {
  const [cursors, setCursors] = useState<string[]>([""]);
  return {
    cursor: cursors[cursors.length - 1],
    page: cursors.length,
    previous: () => setCursors((stack) => stack.slice(0, -1)),
    advance: (next: string) => setCursors((stack) => [...stack, next]),
  };
}
export default function AffiliateHistory({ payouts }: { payouts: boolean }) {
  const pages = useCursors();
  const query = useMemberRead<History>(
    `/v1/affiliate/history${pages.cursor ? "?cursor=" + encodeURIComponent(pages.cursor) : ""}`,
  );
  if (!query.data) return <ReadState {...query} />;
  const { balances, items, nextCursor } = query.data;
  const records = items.filter((item) =>
    payouts
      ? item.kind === "payout"
      : item.kind === "sale" || item.kind === "adjustment",
  );
  return (
    <>
      {payouts && (
        <section className="support-section">
          <h2>Balances by currency</h2>
          {balances.length ? (
            <ul className="support-records">
              {balances.map((balance) => (
                <li key={balance.currency}>
                  <h3>{balance.currency}</h3>
                  <BalanceFields balance={balance} />
                </li>
              ))}
            </ul>
          ) : (
            <p>No balances yet.</p>
          )}
        </section>
      )}
      <section className="support-section">
        <h2>{payouts ? "Payout history" : "Sales and adjustments"}</h2>
        {records.length ? (
          <ul className="support-records">
            {records.map((record) => (
              <li key={record.id}>
                <h3>
                  {record.kind === "sale"
                    ? "Sale"
                    : record.kind === "adjustment"
                      ? "Adjustment"
                      : "Payout"}
                </h3>
                <RecordFields
                  fields={[
                    [
                      "Amount",
                      money(
                        record.amountMinor,
                        record.currency,
                        balances.find(
                          (balance) => balance.currency === record.currency,
                        )?.minorUnitDigits,
                      ),
                    ],
                    ["Status", record.status],
                    ["Recorded", when(record.occurredAt)],
                    ["External payment date", record.paidOn],
                    ["Method", record.method?.replace(/_/g, " ")],
                  ]}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p>
            {payouts ? "No payouts" : "No sales or adjustments"} on this page.
          </p>
        )}
        <PageControls
          {...pages}
          next={nextCursor ? () => pages.advance(nextCursor) : undefined}
        />
      </section>
    </>
  );
}
