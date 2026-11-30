import { Link } from "react-router-dom";
import type { License, SupportPath } from "../../api/admin";
import {
  RecordFields,
  SupportRecords,
  when,
} from "../../components/admin/SupportRecords";
import {
  ActionButton,
  type Action,
  type ActionKind,
} from "../../components/admin/ConfirmAdminAction";
import SupportActions from "../../components/admin/SupportActions";

export function LicenseRecords({
  path,
  select,
  revision,
  showCustomer = false,
}: {
  path: SupportPath;
  select: (action: Action) => void;
  revision: number;
  showCustomer?: boolean;
}) {
  return (
    <SupportRecords<License>
      title={showCustomer ? "License directory" : "Licenses"}
      path={path}
      revision={revision}
      empty="No licenses."
    >
      {(license) => {
        const masked = license.keyLastFour
          ? "•••• " + license.keyLastFour
          : "Key suffix unavailable";
        const actions: ActionKind[] = ["key", "resend", "limit"];
        if (license.status === "active") actions.push("replace");
        if (license.status !== "revoked") actions.push("revoke");
        return (
          <>
            <h3>{masked}</h3>
            <RecordFields
              fields={[
                ["License ID", license.id],
                ["Status", license.status],
                ["Activation limit", license.activationLimit],
                ["Source", license.source],
                ["Created", when(license.createdAt)],
                ["Entitlement ID", license.entitlementId],
                ["Replaced by", license.replacedByLicenseId],
              ]}
            />
            {showCustomer && (
              <Link to={"/admin/customers/" + license.customerId}>
                View customer
              </Link>
            )}
            <div className="support-buttons">
              {actions.map((kind) => (
                <ActionButton
                  key={kind}
                  onSelect={select}
                  action={{
                    kind,
                    id: license.id,
                    subject: "License " + masked + " · " + license.id,
                    activationLimit: license.activationLimit,
                  }}
                />
              ))}
            </div>
          </>
        );
      }}
    </SupportRecords>
  );
}
export default function LicensesPage() {
  return (
    <>
      <h1>Licenses</h1>
      <SupportActions>
        {(controls) => (
          <LicenseRecords
            path="/v1/admin/licenses"
            {...controls}
            showCustomer
          />
        )}
      </SupportActions>
    </>
  );
}
