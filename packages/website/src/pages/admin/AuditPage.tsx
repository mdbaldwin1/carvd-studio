import type { AuditEvent, SupportPath } from "../../api/admin";
import {
  RecordFields,
  SupportRecords,
  when,
} from "../../components/admin/SupportRecords";

export function AuditRecords({
  path,
  revision = 0,
}: {
  path: SupportPath;
  revision?: number;
}) {
  return (
    <SupportRecords<AuditEvent>
      title="Audit activity"
      path={path}
      revision={revision}
      empty="No audit events."
    >
      {(event) => (
        <>
          <h3>{event.action}</h3>
          <RecordFields
            fields={[
              ["Actor", event.actorId],
              ["Target type", event.targetType],
              ["Target ID", event.targetId],
              ["Request ID", event.requestId],
              ["Recorded", when(event.createdAt)],
              ["Activation limit", event.metadata.activationLimit],
              ["Issued license ID", event.metadata.licenseId],
              ["Successor license ID", event.metadata.successorLicenseId],
              [
                "Offline certificates",
                event.metadata.offlineCertificatesRemainValid
                  ? "Remain valid"
                  : null,
              ],
            ]}
          />
        </>
      )}
    </SupportRecords>
  );
}
export default function AuditPage() {
  return (
    <>
      <h1>Audit</h1>
      <AuditRecords path="/v1/admin/audit" />
    </>
  );
}
