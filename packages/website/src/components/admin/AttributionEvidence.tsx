import { type LedgerItem, money } from "../../api/affiliates";
import { RecordFields, when } from "./SupportRecords";
export default function AttributionEvidence({
  attribution,
  digits,
}: {
  attribution: NonNullable<LedgerItem["attribution"]>;
  digits?: number;
}) {
  const details = attribution.details;
  return (
    <>
      <h3>Attribution at settlement</h3>
      <RecordFields
        fields={[
          ["Evidence", attribution.evidence],
          ["Eligibility", attribution.eligibility],
          ["Agreement version", attribution.version],
          ["Rate", attribution.rateBps / 100 + "%"],
          ["Basis", attribution.basis],
          [
            "Net product amount",
            money(attribution.netMinor, attribution.currency, digits),
          ],
          [
            "Total",
            money(attribution.totalMinor, attribution.currency, digits),
          ],
          ["Attribution window", attribution.windowDays + " days"],
          ["Hold", attribution.holdDays + " days"],
          ["Attribution ID", details?.tokenId],
          ["Issued", when(details?.issuedAt ?? null)],
          ["Expires", when(details?.expiresAt ?? null)],
          ["Coupon ID", details?.couponId],
          ["Bound", when(details?.boundAt ?? null)],
        ]}
      />
    </>
  );
}
