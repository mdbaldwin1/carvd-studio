import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { MemberDetail } from "../../api/affiliates";
import {
  AffiliateCommands,
  CommandForm,
} from "../../components/admin/AffiliateCommands";
import {
  ReadState,
  RecordFields,
  useSupportRead,
} from "../../components/admin/SupportRecords";
type MemberPath = `/v1/admin/affiliates/${string}`;
function LicenseGrant({
  data,
  path,
  subject,
}: {
  data: MemberDetail;
  path: MemberPath;
  subject: string;
}) {
  const [decision, setDecision] = useState("");
  if (data.program.complimentaryLicenseId)
    return <p>Issued license {data.program.complimentaryLicenseId}</p>;
  return (
    <>
      <p>
        {data.customerId
          ? "Queue a license for the linked commerce customer."
          : "Check the customer directory for a matching account before choosing how to issue this license."}
      </p>
      {!data.customerId && <Link to="/admin/customers">Find customer</Link>}
      <CommandForm
        label={
          decision === "existing"
            ? "Link and issue license"
            : "Issue complimentary license"
        }
        path={`${path}/complimentary-license`}
        subject={subject}
        description="Grant a perpetual license and queue its delivery."
        disabled={!data.customerId && !decision}
        values={(fields) => {
          if (data.customerId) return {} as Record<string, string | boolean>;
          if (decision === "existing")
            return { customerId: String(fields.get("customerId")).trim() };
          return { createCustomer: true };
        }}
      >
        {!data.customerId && (
          <>
            <label>
              Customer decision
              <select
                required
                value={decision}
                onChange={(event) => setDecision(event.target.value)}
              >
                <option value="">Choose a customer decision</option>
                <option value="existing">Link an existing customer</option>
                <option value="create">
                  No match found — create a customer
                </option>
              </select>
            </label>
            {decision === "existing" && (
              <label>
                Customer ID
                <input
                  required
                  name="customerId"
                  pattern="[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"
                />
              </label>
            )}
          </>
        )}
      </CommandForm>
    </>
  );
}
function Member({ id, revision }: { id: string; revision: number }) {
  const path: MemberPath = `/v1/admin/affiliates/${encodeURIComponent(id)}`,
    query = useSupportRead<MemberDetail>(path, undefined, revision);
  if (!query.data) return <ReadState {...query} />;
  const detail = query.data,
    program = detail.program,
    subject = "Affiliate " + id;
  return (
    <>
      <RecordFields
        fields={[
          ["Member ID", id],
          ["Membership", detail.suspended ? "Suspended" : "Active"],
          [
            "Customer",
            detail.customerId ? (
              <Link to={"/admin/customers/" + detail.customerId}>
                {detail.customerId}
              </Link>
            ) : (
              "Unlinked"
            ),
          ],
          ["Referral code", program.referralCode ?? "None"],
          ["Accepted agreement", program.agreementVersion],
          ["Awaiting acceptance", detail.offeredVersion],
          ["Rate", program.rateBps / 100 + "%"],
          ["Attribution window", program.attributionWindowDays + " days"],
        ]}
      />
      <Link to={"/admin/commissions/" + id}>
        Review commissions and payouts
      </Link>
      <section className="support-section">
        <h2>Membership and referrals</h2>
        <div className="support-buttons">
          <CommandForm
            label={
              detail.suspended ? "Reactivate membership" : "Suspend membership"
            }
            path={`${path}/status`}
            subject={subject}
            description={
              detail.suspended
                ? "Allow new eligible referrals again."
                : "Stop new attribution and invalidate existing referral tokens. Historical balances and licenses remain available."
            }
            values={{ status: detail.suspended ? "active" : "suspended" }}
          />
          <CommandForm
            label={
              program.referralCode
                ? "Rotate referral code"
                : "Generate referral code"
            }
            path={`${path}/code`}
            subject={subject}
            description="Generate a new sharing code and invalidate existing tokens."
            values={{ operation: "generate" }}
          />
          {program.referralCode && (
            <CommandForm
              label="Revoke referral code"
              path={`${path}/code`}
              subject={subject}
              description="Remove the code and invalidate its tokens."
              values={{ operation: "revoke" }}
            />
          )}
        </div>
        <CommandForm
          label="Bind coupon"
          path={`${path}/coupon`}
          subject={subject}
          values={(fields) => ({ coupon: String(fields.get("coupon")) })}
        >
          <label>
            Stripe coupon ID
            <input
              name="coupon"
              required
              maxLength={80}
              pattern="[a-zA-Z0-9_\-]+"
            />
          </label>
        </CommandForm>
      </section>
      <section className="support-section">
        <h2>Program terms</h2>
        <p>{program.agreement}</p>
        <p>{program.disclosure}</p>
        <CommandForm
          label="Offer revised terms"
          path={`${path}/terms`}
          subject={subject}
          description="The affiliate must accept the new version before it applies."
          values={(fields) => ({
            rateBps: Number(fields.get("rate")),
            windowDays: Number(fields.get("days")),
          })}
        >
          <label>
            Commission rate (basis points)
            <input
              type="number"
              min="1"
              max="10000"
              name="rate"
              defaultValue={program.rateBps}
              required
            />
          </label>
          <label>
            Attribution window (days)
            <input
              type="number"
              min="1"
              max="365"
              name="days"
              defaultValue={program.attributionWindowDays}
              required
            />
          </label>
        </CommandForm>
      </section>
      <section className="support-section">
        <h2>Complimentary license</h2>
        <LicenseGrant data={detail} path={path} subject={subject} />
      </section>
      <section className="support-section">
        <h2>Private follow-up</h2>
        <CommandForm
          label="Save private note"
          path={`${path}/note`}
          subject={subject}
          values={(fields) => ({ note: String(fields.get("note")) })}
        >
          <label>
            Follow-up note
            <select name="note" defaultValue={detail.note ?? "clear"}>
              {[
                "clear",
                "disclosure_follow_up",
                "agreement_follow_up",
                "payout_follow_up",
              ].map((note) => (
                <option key={note} value={note}>
                  {note === "clear" ? "None" : note.replace(/_/g, " ")}
                </option>
              ))}
            </select>
          </label>
        </CommandForm>
      </section>
    </>
  );
}
export default function AffiliateDetailPage() {
  const { id } = useParams();
  return id ? (
    <>
      <Link to="/admin/affiliates">All affiliates</Link>
      <h1>Affiliate details</h1>
      <AffiliateCommands key={id}>
        {(revision) => <Member id={id} revision={revision} />}
      </AffiliateCommands>
    </>
  ) : null;
}
