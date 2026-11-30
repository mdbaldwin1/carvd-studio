import { useEffect, useRef, useState } from "react";
import { apiRequest } from "../../api/request";
import {
  useMemberRead,
  type Invitation,
  type Program,
} from "../../api/affiliates";
import { authClient } from "../../auth/auth-client";
import SignOutButton from "../../auth/SignOutButton";
import { ReadState, RecordFields } from "../../components/admin/SupportRecords";
import { Button } from "../../components/ui/button";

function Offer({
  offer,
  accepted,
}: {
  offer: Invitation;
  accepted: () => void;
}) {
  const [checked, setChecked] = useState(false),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function claim() {
    if (!checked || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError("");
    try {
      const result = await apiRequest<{ affiliateId: string }>(
        "/v1/affiliate/claim",
        {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            invitationId: offer.id,
            agreementVersion: offer.version,
            claimToken: offer.claimToken,
            accept: true,
          }),
        },
      );
      if (result.affiliateId !== offer.id) throw new Error();
      if (!controller.signal.aborted) accepted();
    } catch {
      if (!controller.signal.aborted)
        setError(
          "Acceptance could not be confirmed. Refresh the agreement to check the current offer.",
        );
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setPending(false);
      }
    }
  }
  return (
    <section className="support-section">
      <h2>Agreement awaiting acceptance</h2>
      <p>Version {offer.version}</p>
      <p>{offer.agreement}</p>
      <h3>Disclosure</h3>
      <p>{offer.disclosure}</p>
      <label>
        <input
          type="checkbox"
          checked={checked}
          disabled={pending}
          onChange={(event) => setChecked(event.target.checked)}
        />{" "}
        I accept version {offer.version} of the agreement and its disclosure.
      </label>
      <div>
        <Button
          disabled={!checked || pending || Boolean(error)}
          onClick={() => void claim()}
        >
          Accept agreement
        </Button>
      </div>
      {error && (
        <>
          <p role="alert">{error}</p>
          <a href={window.location.pathname}>Refresh agreement</a>
        </>
      )}
    </section>
  );
}
function Invitations({
  invitee = false,
  onAccepted,
}: {
  invitee?: boolean;
  onAccepted: () => void;
}) {
  const query = useMemberRead<{ invitation: Invitation | null }>(
    "/v1/affiliate/invitation",
  );
  if (!query.data) return <ReadState {...query} />;
  const offer = query.data.invitation;
  return offer ? (
    <Offer key={offer.id + offer.version} offer={offer} accepted={onAccepted} />
  ) : invitee ? (
    <p>No invitation is available for this verified account.</p>
  ) : null;
}
function AcceptedProgram() {
  const query = useMemberRead<Program>("/v1/affiliate/program");
  if (!query.data) return <ReadState {...query} />;
  const program = query.data;
  const link = program.referralCode
    ? window.location.origin +
      "/pricing#ref=" +
      encodeURIComponent(program.referralCode)
    : null;
  return (
    <section className="support-section">
      <h2>Accepted agreement</h2>
      <RecordFields
        fields={[
          ["Version", program.agreementVersion],
          ["Commission rate", program.rateBps / 100 + "%"],
          ["Attribution window", program.attributionWindowDays + " days"],
          ["Hold period", program.holdDays + " days"],
          [
            "Complimentary license",
            program.complimentaryLicenseId ?? "None issued",
          ],
        ]}
      />
      <p>{program.agreement}</p>
      <h3>Disclosure</h3>
      <p>{program.disclosure}</p>
      <h2>Referral link</h2>
      {link ? (
        <>
          <p>
            Code <strong>{program.referralCode}</strong>
          </p>
          <a href={link} rel="noreferrer">
            {link}
          </a>
        </>
      ) : (
        <p>No active referral code.</p>
      )}
    </section>
  );
}
export default function AffiliateProgramPage({
  invitee = false,
}: {
  invitee?: boolean;
}) {
  const { data } = authClient.useSession();
  const [revision, setRevision] = useState(0);
  if (invitee)
    return (
      <main className="account-panel">
        <title>Affiliate invitation | Carvd Studio</title>
        <h1>Affiliate invitation</h1>
        <Invitations
          invitee
          onAccepted={() => window.location.replace("/affiliate/program")}
        />
        <SignOutButton />
      </main>
    );
  return (
    <>
      <h1>Affiliate program</h1>
      {data?.user.suspended ? (
        <p>
          Your membership is suspended. Your sales and payout history remain
          available.
        </p>
      ) : (
        <div className="affiliate-sections" key={revision}>
          <Invitations onAccepted={() => setRevision((n) => n + 1)} />
          <AcceptedProgram />
        </div>
      )}
    </>
  );
}
