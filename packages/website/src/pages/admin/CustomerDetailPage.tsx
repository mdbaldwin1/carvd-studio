import AttributionEvidence from "../../components/admin/AttributionEvidence";
import { money } from "../../api/affiliates";
import { Link, useParams } from "react-router-dom";
import type {
  CertificateIssuance,
  Customer,
  Device,
  Entitlement,
  Purchase,
  SupportPath,
} from "../../api/admin";
import {
  ReadState,
  customerName,
  RecordFields,
  SupportRecords,
  useSupportRead,
  when,
} from "../../components/admin/SupportRecords";
import { ActionButton } from "../../components/admin/ConfirmAdminAction";
import SupportActions from "../../components/admin/SupportActions";
import { LicenseRecords } from "./LicensesPage";
import { AuditRecords } from "./AuditPage";

function Detail({ id }: { id: string }) {
  const path: SupportPath = `/v1/admin/customers/${encodeURIComponent(id)}`;
  const request = useSupportRead<Customer>(path);
  const customer = request.data;
  return (
    <>
      <Link to="/admin/customers">All customers</Link>
      <h1>{customerName(customer?.displayName) || "Customer details"}</h1>
      {!customer ? (
        <ReadState {...request} />
      ) : (
        <>
          <RecordFields
            fields={[
              ["Customer ID", customer.id],
              ["Created", when(customer.createdAt)],
              ["Email", "Hidden"],
            ]}
          />
          <SupportActions>
            {({ select, revision, auditRevision }) => (
              <>
                <div className="support-buttons">
                  {(["email", "issue"] as const).map((kind) => (
                    <ActionButton
                      key={kind}
                      action={{
                        kind,
                        id: customer.id,
                        subject:
                          "Customer " +
                          (customerName(customer.displayName) ?? "") +
                          " · " +
                          customer.id,
                      }}
                      onSelect={select}
                    />
                  ))}
                </div>
                <SupportRecords<Purchase>
                  path={`${path}/purchases`}
                  title="Purchases"
                  empty="No purchases."
                >
                  {(purchase) => (
                    <>
                      <RecordFields
                        fields={[
                          ["Order ID", purchase.providerOrderId],
                          ["Provider", purchase.provider],
                          ["Status", purchase.status],
                          ["Purchased", when(purchase.purchasedAt)],
                          [
                            "Refund status",
                            purchase.refund &&
                              {
                                none: "No refund",
                                partial: "Partially refunded",
                                full: "Fully refunded",
                              }[purchase.refund.state],
                          ],
                          [
                            "Refunded amount",
                            purchase.refund && purchase.refund.state !== "none"
                              ? money(
                                  purchase.refund.amountMinor,
                                  purchase.refund.currency,
                                  purchase.refund.currencyExponent,
                                )
                              : null,
                          ],
                          ["Refunded", when(purchase.refundedAt)],
                          ["Purchase ID", purchase.id],
                          ["Plan ID", purchase.planId],
                        ]}
                      />
                      {purchase.affiliateAttribution && (
                        <>
                          <AttributionEvidence
                            attribution={purchase.affiliateAttribution}
                            digits={
                              purchase.affiliateAttribution.currencyExponent
                            }
                          />
                          <Link
                            to={
                              "/admin/commissions/" +
                              purchase.affiliateAttribution.affiliateId
                            }
                          >
                            View affiliate commissions
                          </Link>
                        </>
                      )}
                    </>
                  )}
                </SupportRecords>
                <SupportRecords<Entitlement>
                  path={`${path}/entitlements`}
                  title="Entitlements"
                  revision={revision}
                  empty="No entitlements."
                >
                  {(item) => (
                    <RecordFields
                      fields={[
                        ["Entitlement", item.code],
                        ["Status", item.status],
                        ["Source", item.sourceType],
                        ["Source ID", item.sourceId],
                        ["Entitlement ID", item.id],
                        ["Starts", when(item.startsAt)],
                        ["Ends", when(item.endsAt)],
                      ]}
                    />
                  )}
                </SupportRecords>
                <LicenseRecords
                  path={`${path}/licenses`}
                  select={select}
                  revision={revision}
                />
                <SupportRecords<Device>
                  path={`${path}/devices`}
                  title="Devices"
                  revision={revision}
                  empty="No devices."
                >
                  {(device) => (
                    <>
                      <h3>{device.deviceName}</h3>
                      <RecordFields
                        fields={[
                          ["Device ID", device.id],
                          ["License ID", device.licenseId],
                          ["Activated", when(device.activatedAt)],
                          ["Deactivated", when(device.deactivatedAt)],
                          [
                            "Status",
                            device.deactivatedAt ? "Inactive" : "Active",
                          ],
                        ]}
                      />
                      {!device.deactivatedAt && (
                        <ActionButton
                          action={{
                            kind: "deactivate",
                            id: device.id,
                            subject: device.deviceName + " · " + device.id,
                          }}
                          onSelect={select}
                        />
                      )}
                    </>
                  )}
                </SupportRecords>
                <SupportRecords<CertificateIssuance>
                  path={`${path}/certificates`}
                  title="Certificate history"
                  revision={revision}
                  empty="No recorded certificate issuances."
                >
                  {(issuance) => (
                    <RecordFields
                      fields={[
                        ["Issued", when(issuance.issuedAt)],
                        ["License ID", issuance.licenseId],
                        ["Device ID", issuance.activationId],
                      ]}
                    />
                  )}
                </SupportRecords>
                <AuditRecords path={`${path}/audit`} revision={auditRevision} />
              </>
            )}
          </SupportActions>
        </>
      )}
    </>
  );
}
export default function CustomerDetailPage() {
  const { id } = useParams();
  return id ? <Detail key={id} id={id} /> : null;
}
