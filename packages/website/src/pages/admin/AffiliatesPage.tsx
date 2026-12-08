import { Link } from "react-router-dom";
import type { Member } from "../../api/affiliates";
import {
  SupportRecords,
  RecordFields,
} from "../../components/admin/SupportRecords";
import {
  AffiliateCommands,
  CommandForm,
} from "../../components/admin/AffiliateCommands";
export function MemberDirectory({
  commissions = false,
  revision = 0,
}: {
  commissions?: boolean;
  revision?: number;
}) {
  return (
    <SupportRecords<Member>
      path="/v1/admin/affiliates"
      revision={revision}
      title="Member directory"
      empty="No affiliate memberships yet."
    >
      {(member) => (
        <>
          <h3>
            <Link
              to={`/admin/${commissions ? "commissions" : "affiliates"}/${encodeURIComponent(member.id)}`}
            >
              {member.code || member.id}
            </Link>
          </h3>
          <RecordFields
            fields={[
              ["Member ID", member.id],
              ["Membership", member.suspended ? "Suspended" : "Active"],
              ["Agreement version", member.version],
            ]}
          />
        </>
      )}
    </SupportRecords>
  );
}
export default function AffiliatesPage() {
  return (
    <>
      <h1>Affiliates</h1>
      <AffiliateCommands>
        {(revision) => (
          <>
            <section className="support-section">
              <h2>Invite an affiliate</h2>
              <p>
                The recipient can review the invitation after signing in with
                the matching verified email.
              </p>
              <CommandForm
                key={revision}
                label="Invite affiliate"
                path="/v1/admin/affiliate-invitations"
                subject="Create an invitation for this email address."
                values={(fields) => ({
                  email: String(fields.get("email")).trim(),
                })}
              >
                <label>
                  Invitation email
                  <input type="email" required maxLength={254} name="email" />
                </label>
              </CommandForm>
            </section>
            <MemberDirectory revision={revision} />
          </>
        )}
      </AffiliateCommands>
    </>
  );
}
