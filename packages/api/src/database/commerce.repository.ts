import { Inject, Injectable } from "@nestjs/common";
import { createHash, createHmac } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { Configuration } from "../config/configuration";
import { RecoveryRepository, customerEmailHmac } from "./recovery.repository";
import { isPostgresText, isPostgresUtcTimestamp } from "./postgres-values";
import {
  licenseKeyHmac,
  normalizeLicenseKey,
} from "../security/license-key.service";
import {
  DRIZZLE_DATABASE,
  type Database,
  type DatabaseAccess,
} from "./database.provider";
import {
  activations,
  customers,
  entitlements,
  legacyActivationReleases,
  licenses,
  plans,
  products,
  providerEvents,
  purchases,
} from "./schema";
import {
  ImportConflictError,
  type ImportConflict,
  type ImportCounts,
  type ImportEntity,
  type ImportReport,
  type LegacyLicenseManifest,
  type CommerceLicenseSnapshot,
  type ProviderLicenseEvent,
  type ProviderEventResult,
} from "./contracts";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
const emptyCounts = (): ImportCounts => ({
  customers: 0,
  purchases: 0,
  entitlements: 0,
  licenses: 0,
  activations: 0,
});
function idFor(provider: string, kind: string, sourceId: string): string {
  const bytes = createHash("sha256")
    .update(`carvd:${provider}:${kind}\0${sourceId}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 15) | 80;
  bytes[8] = (bytes[8]! & 63) | 128;
  const h = bytes.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
const safeId = (id: unknown) =>
  typeof id === "string" && /^[a-zA-Z0-9:_-]{1,160}$/.test(id)
    ? id
    : "invalid-record";
function reportFor(
  manifest: CommerceLicenseSnapshot,
  mode: "dry-run" | "apply",
): ImportReport {
  return {
    mode,
    ok: false,
    sourceCounts: {
      customers: manifest.customers?.length ?? 0,
      purchases: manifest.orders?.length ?? 0,
      entitlements: manifest.orders?.length ?? 0,
      licenses: manifest.licenses?.length ?? 0,
      activations: manifest.instances?.length ?? 0,
    },
    inserted: emptyCounts(),
    updated: emptyCounts(),
    skipped: emptyCounts(),
    conflicts: [],
    recovery: {
      missingCustomerEmails: 0,
      missingLicenseKeys: 0,
      mismatchedCustomerEmails: 0,
      mismatchedLicenseKeys: 0,
    },
    checkedKeyHashes: [],
  };
}
function conflictsFor(source: CommerceLicenseSnapshot): ImportConflict[] {
  const conflicts: ImportConflict[] = [];
  const add = (code: ImportConflict["code"], id: unknown) =>
    conflicts.push({ code, recordId: safeId(id) });
  if (
    source.version !== 1 ||
    !["lemonsqueezy", "stripe", "manual"].includes(source.provider) ||
    typeof source.testMode !== "boolean" ||
    ![
      source.customers,
      source.orders,
      source.licenses,
      source.instances,
      source.mappings,
    ].every(Array.isArray)
  )
    return [{ code: "invalid_manifest", recordId: "manifest" }];
  for (const collection of [
    source.customers,
    source.orders,
    source.licenses,
    source.instances,
  ]) {
    const seen = new Set<string>();
    for (const row of collection) {
      if (
        Object.values(row).some(
          (value) => typeof value === "string" && !isPostgresText(value),
        )
      )
        add("invalid_manifest", "invalid-record");
      if (typeof row?.id !== "string" || !row.id)
        add("invalid_manifest", row?.id);
      else if (seen.has(row.id)) add("duplicate_id", row.id);
      else seen.add(row.id);
    }
  }
  const date = (value: unknown, id: string, nullable = false) => {
    if (nullable && value === null) return;
    if (!isPostgresUtcTimestamp(value)) add("invalid_date", id);
  };
  for (const row of source.customers)
    if (
      typeof row.email !== "string" ||
      !row.email.trim() ||
      typeof row.displayName !== "string"
    )
      add("invalid_manifest", row.id);
  const mappingIds = new Set<string>();
  for (const row of source.mappings) {
    if (
      Object.values(row).some(
        (value) => typeof value === "string" && !isPostgresText(value),
      )
    )
      add("invalid_manifest", "mapping");
    const key = JSON.stringify([row.productId, row.variantId]);
    if (mappingIds.has(key)) add("duplicate_id", "mapping");
    mappingIds.add(key);
    if (
      typeof row.productId !== "string" ||
      typeof row.variantId !== "string" ||
      row.productCode !== "carvd-studio" ||
      row.planCode !== "desktop-v1-perpetual"
    )
      add("unknown_mapping", "mapping");
  }
  for (const row of source.orders) {
    if (!source.customers.some((customer) => customer.id === row.customerId))
      add("missing_association", row.id);
    if (!mappingIds.has(JSON.stringify([row.productId, row.variantId])))
      add("unknown_mapping", row.id);
    if (!["paid", "refunded", "disputed", "void"].includes(row.status))
      add("invalid_manifest", row.id);
    date(row.purchasedAt, row.id);
    date(row.refundedAt, row.id, true);
  }
  const keyOwners = new Map<string, string>();
  for (const row of source.licenses) {
    if (!source.orders.some((order) => order.id === row.orderId))
      add("missing_association", row.id);
    if (
      !Number.isInteger(row.activationLimit) ||
      row.activationLimit < 1 ||
      row.activationLimit > 2147483647 ||
      !["active", "disabled", "revoked"].includes(row.status)
    )
      add("invalid_manifest", row.id);
    date(row.createdAt, row.id);
    if (row.sourceUpdatedAt !== undefined && row.sourceUpdatedAt !== null)
      date(row.sourceUpdatedAt, row.id);
    try {
      const normalized = normalizeLicenseKey(row.key);
      if (keyOwners.has(normalized)) add("key_collision", row.id);
      else keyOwners.set(normalized, row.id);
    } catch {
      add("invalid_manifest", row.id);
    }
  }
  if (source.instanceSnapshot !== undefined) {
    const snapshot = source.instanceSnapshot;
    if (
      !snapshot ||
      snapshot.source !== "provider-export" ||
      !Array.isArray(snapshot.completeLicenseIds) ||
      new Set(snapshot.completeLicenseIds).size !==
        snapshot.completeLicenseIds.length ||
      snapshot.completeLicenseIds.some(
        (id) => !source.licenses.some((license) => license.id === id),
      )
    )
      add("invalid_manifest", "snapshot");
    else date(snapshot.capturedAt, "snapshot");
  }
  for (const row of source.instances) {
    if (!source.licenses.some((license) => license.id === row.licenseId))
      add("missing_association", "instance");
    if (typeof row.deviceName !== "string") add("invalid_manifest", "instance");
    date(row.activatedAt, "instance");
    date(row.deactivatedAt, "instance", true);
  }
  return conflicts;
}

@Injectable()
export class CommerceRepository {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly access: DatabaseAccess,
    @Inject(Configuration) private readonly configuration: Configuration,
    @Inject(RecoveryRepository) private readonly recovery: RecoveryRepository,
  ) {}

  async applyLegacyManifest(
    manifest: LegacyLicenseManifest,
    mode: "dry-run" | "apply",
  ): Promise<ImportReport> {
    const report = reportFor(manifest, mode);
    report.conflicts = conflictsFor(manifest);
    if (manifest.provider !== "lemonsqueezy")
      report.conflicts.push({ code: "invalid_manifest", recordId: "manifest" });
    if (report.conflicts.length) return report;
    // Even an empty operator rehearsal must verify recovery configuration.
    void this.configuration.fieldEncryption;
    try {
      return await this.access.get().transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext('carvd-commerce'))`,
        );
        return this.reconcile(tx, manifest, mode, "import");
      });
    } catch (error) {
      if (error instanceof ImportConflictError) return error.report;
      throw error;
    }
  }

  private async reconcile(
    tx: Transaction,
    manifest: CommerceLicenseSnapshot,
    mode: "dry-run" | "apply",
    scope: "import" | "event",
  ): Promise<ImportReport> {
    const report = reportFor(manifest, mode);
    report.conflicts = conflictsFor(manifest);
    if (report.conflicts.length) throw new ImportConflictError(report);
    const sourceId = (kind: string, id: string) =>
      idFor(manifest.provider, kind, id);
    const textValues = (values: string[]) => sql`
      select value from jsonb_array_elements_text(${JSON.stringify(values)}::jsonb)
    `;
    const uuidValues = (values: string[]) => sql`
      select value::uuid from jsonb_array_elements_text(${JSON.stringify(values)}::jsonb)
    `;
    const customerIds = manifest.customers.map((row) =>
      sourceId("customer", row.id),
    );
    const purchaseIds = manifest.orders.map((row) =>
      sourceId("purchase", row.id),
    );
    const grantIds = manifest.orders.map((row) =>
      sourceId("entitlement", row.id),
    );
    const incomingLicenseIds = manifest.licenses.map((row) =>
      sourceId("license", row.id),
    );
    const incomingKeyHmacs = manifest.licenses.map((row) =>
      licenseKeyHmac(row.key, this.configuration.licenseKeyHmacPepper),
    );
    const orderIds = manifest.orders.map((row) => row.id);
    const sourceLicenseIds = manifest.licenses.map((row) => row.id);
    const existingCustomers = customerIds.length
      ? await tx
          .select()
          .from(customers)
          .where(sql`${customers.id} in (${uuidValues(customerIds)})`)
      : [];
    const existingPurchases = orderIds.length
      ? await tx.select().from(purchases).where(sql`
            ${purchases.id} in (${uuidValues(purchaseIds)})
            or (${purchases.provider} = ${manifest.provider}
              and ${purchases.providerOrderId} in (${textValues(orderIds)}))
          `)
      : [];
    const resolvedPurchaseIds = manifest.orders.map(
      (row) =>
        existingPurchases.find(
          (purchase) =>
            purchase.provider === manifest.provider &&
            purchase.providerOrderId === row.id,
        )?.id ?? sourceId("purchase", row.id),
    );
    const existingGrants = resolvedPurchaseIds.length
      ? await tx.select().from(entitlements).where(sql`
            ${entitlements.id} in (${uuidValues(grantIds)})
            or (${entitlements.sourceType} = 'purchase'
              and ${entitlements.sourceId} in (${uuidValues(resolvedPurchaseIds)}))
          `)
      : [];
    const resolvedGrantIds = manifest.orders.map((row, index) => {
      const purchaseId = resolvedPurchaseIds[index]!;
      return (
        existingGrants.find(
          (grant) =>
            grant.sourceType === "purchase" &&
            grant.sourceId === purchaseId &&
            grant.code === "desktop_v1",
        )?.id ?? sourceId("entitlement", row.id)
      );
    });
    // Match activation's lock order (license first), but never lock customers
    // outside the incoming provider identities and affected order siblings.
    const existingLicenses =
      sourceLicenseIds.length ||
      incomingKeyHmacs.length ||
      resolvedGrantIds.length
        ? await tx
            .select()
            .from(licenses)
            .where(
              sql`
            (${licenses.source} = ${manifest.provider}
              and ${licenses.sourceLicenseId} in (${textValues(sourceLicenseIds)}))
            or ${licenses.keyHmac} in (${textValues(incomingKeyHmacs)})
            or ${licenses.entitlementId} in (${uuidValues(resolvedGrantIds)})
          `,
            )
            .for("update")
        : [];
    // Both callers hold the commerce advisory lock. Compare provider timestamps
    // in PostgreSQL so microseconds survive and overlapping hydration cannot
    // overwrite a version that committed while this request was in flight.
    const versions = manifest.licenses.map((row) => ({
      id: row.id,
      sourceUpdatedAt: row.sourceUpdatedAt ?? null,
    }));
    const stale = versions.length
      ? await tx.execute<{ source_license_id: string }>(sql`
      select l.source_license_id from licenses l
      join jsonb_to_recordset(${JSON.stringify(versions)}::jsonb)
        as incoming(id text, "sourceUpdatedAt" text)
        on l.source_license_id = incoming.id
      where l.source = ${manifest.provider}
        and l.source_updated_at is not null
        and (incoming."sourceUpdatedAt" is null
          or incoming."sourceUpdatedAt"::timestamptz <= l.source_updated_at)
    `)
      : { rows: [] };
    const staleIds = new Set(stale.rows.map((row) => row.source_license_id));
    const freshOrders = new Set(
      manifest.licenses
        .filter((row) => !staleIds.has(row.id))
        .map((row) => row.orderId),
    );
    // Orders reconcile independently. A full refund has terminal precedence
    // even if none of the order's license versions changed.
    const completeIds = new Set(
      manifest.instanceSnapshot?.completeLicenseIds ?? [],
    );
    const staleInstances =
      manifest.instanceSnapshot && completeIds.size
        ? await tx.execute<{ source_license_id: string }>(sql`
        select source_license_id from licenses where source = ${manifest.provider}
        and source_license_id in (${textValues([...completeIds])})
        and source_instances_updated_at >= ${manifest.instanceSnapshot.capturedAt}::timestamptz
      `)
        : { rows: [] };
    const staleInstanceIds = new Set(
      staleInstances.rows.map((row) => row.source_license_id),
    );
    const eligibleInstances = manifest.instances.filter((row) =>
      completeIds.has(row.licenseId)
        ? !staleInstanceIds.has(row.licenseId)
        : !staleIds.has(row.licenseId) &&
          !existingLicenses.some(
            (license) =>
              license.source === manifest.provider &&
              license.sourceLicenseId === row.licenseId &&
              license.sourceInstancesUpdatedAt !== null,
          ),
    );
    report.skipped.activations +=
      manifest.instances.length - eligibleInstances.length;
    const scopedLicenseIds = [
      ...new Set([
        ...incomingLicenseIds,
        ...existingLicenses.map((row) => row.id),
      ]),
    ];
    const incomingActivationIds = eligibleInstances.map((row) =>
      sourceId("instance", row.id),
    );
    const incomingLegacyInstanceIds = eligibleInstances.map((row) => row.id);
    const existingActivations =
      scopedLicenseIds.length ||
      incomingActivationIds.length ||
      incomingLegacyInstanceIds.length
        ? await tx.select().from(activations).where(sql`
            ${activations.licenseId} in (${uuidValues(scopedLicenseIds)})
            or ${activations.id} in (${uuidValues(incomingActivationIds)})
            or ${activations.legacyInstanceId} in (${textValues(incomingLegacyInstanceIds)})
          `)
        : [];
    const existingProducts = await tx
      .select()
      .from(products)
      .where(eq(products.code, "carvd-studio"));
    const existingPlans = await tx
      .select()
      .from(plans)
      .where(eq(plans.code, "desktop-v1-perpetual"));
    const productId =
      existingProducts.find((row) => row.code === "carvd-studio")?.id ??
      idFor("catalog", "product", "carvd-studio");
    const planId =
      existingPlans.find((row) => row.code === "desktop-v1-perpetual")?.id ??
      idFor("catalog", "plan", "desktop-v1-perpetual");
    const existingCustomerIds = new Set(existingCustomers.map((row) => row.id));
    const eligibleCustomers = manifest.customers.filter(
      (row) =>
        // Independent orders still need their missing customer dependencies.
        // Freshness gates updates to existing customers, never initial inserts.
        !existingCustomerIds.has(sourceId("customer", row.id)) ||
        !staleIds.size ||
        manifest.orders.some(
          (order) => order.customerId === row.id && freshOrders.has(order.id),
        ),
    );
    report.skipped.customers +=
      manifest.customers.length - eligibleCustomers.length;
    const customerRows = eligibleCustomers.map((row) => ({
      id: sourceId("customer", row.id),
      emailHash: customerEmailHmac(
        row.email,
        this.configuration.licenseKeyHmacPepper,
      ),
      displayName: row.displayName.includes("@") ? "" : row.displayName,
    }));
    const purchaseRows = manifest.orders.map((row) => {
      const existing = existingPurchases.find(
        (p) => p.provider === manifest.provider && p.providerOrderId === row.id,
      );
      // The same commerce lock covers refunds and upserts. A full refund is
      // terminal: license versions cannot authorize an order to become paid
      // again. An explicit order transition would need its own future contract.
      return {
        id: existing?.id ?? sourceId("purchase", row.id),
        customerId: sourceId("customer", row.customerId),
        planId,
        provider: manifest.provider,
        providerOrderId: row.id,
        status:
          existing?.status === "refunded" ? ("refunded" as const) : row.status,
        purchasedAt: existing?.purchasedAt ?? new Date(row.purchasedAt),
        refundedAt:
          existing?.status === "refunded"
            ? existing.refundedAt
            : row.refundedAt === null
              ? null
              : new Date(row.refundedAt),
      };
    });
    const grantRows = purchaseRows.map((row) => {
      const existing = existingGrants.find(
        (grant) =>
          grant.sourceType === "purchase" &&
          grant.sourceId === row.id &&
          grant.code === "desktop_v1",
      );
      return {
        id: existing?.id ?? sourceId("entitlement", row.providerOrderId),
        customerId: row.customerId,
        code: "desktop_v1",
        sourceType: "purchase" as const,
        sourceId: row.id,
        // A sibling's license update never re-grants withdrawn shared access.
        status:
          row.status === "paid"
            ? (existing?.status ?? ("active" as const))
            : ("revoked" as const),
        startsAt: existing ? existing.startsAt : row.purchasedAt,
        endsAt: existing?.endsAt ?? null,
      };
    });
    const licenseRows = manifest.licenses.map((row) => {
      const purchase = purchaseRows.find(
        (p) => p.providerOrderId === row.orderId,
      )!;
      const grant = grantRows.find((g) => g.sourceId === purchase.id)!;
      const keyHmac = licenseKeyHmac(
        row.key,
        this.configuration.licenseKeyHmacPepper,
      );
      if (report.checkedKeyHashes.length < 10)
        report.checkedKeyHashes.push(keyHmac);
      const existingSource = existingLicenses.find(
        (l) => l.source === manifest.provider && l.sourceLicenseId === row.id,
      );
      const existingKey = existingLicenses.find((l) => l.keyHmac === keyHmac);
      if (
        (existingKey && existingKey.id !== existingSource?.id) ||
        (existingSource && existingSource.keyHmac !== keyHmac)
      )
        report.conflicts.push({
          code: "key_collision",
          recordId: safeId(row.id),
        });
      if (
        existingSource &&
        (existingSource.customerId !== purchase.customerId ||
          existingSource.entitlementId !== grant.id)
      )
        report.conflicts.push({
          code: "association_conflict",
          recordId: safeId(row.id),
        });
      const normalizedKey = normalizeLicenseKey(row.key);
      const candidate = {
        id: existingSource?.id ?? sourceId("license", row.id),
        customerId: purchase.customerId,
        entitlementId: grant.id,
        keyHmac,
        keyLastFour: normalizedKey.length > 4 ? normalizedKey.slice(-4) : "",
        keySuffixSafe: normalizedKey.length > 4,
        activationLimit:
          existingSource?.adminActivationLimit ?? row.activationLimit,
        status:
          purchase.status === "paid" &&
          !existingSource?.replacedByLicenseId &&
          !existingSource?.adminRevokedAt
            ? row.status
            : ("revoked" as const),
        source: manifest.provider,
        sourceLicenseId: row.id,
        sourceUpdatedAt: row.sourceUpdatedAt ?? null,
        createdAt: new Date(row.createdAt),
      };
      if (existingSource && staleIds.has(row.id)) {
        return {
          ...candidate,
          customerId: existingSource.customerId,
          entitlementId: existingSource.entitlementId,
          keyHmac: existingSource.keyHmac,
          activationLimit: existingSource.activationLimit,
          status:
            purchase.status === "paid"
              ? existingSource.status
              : ("revoked" as const),
          sourceUpdatedAt: existingSource.sourceUpdatedAt,
          createdAt: existingSource.createdAt,
        };
      }
      return candidate;
    });
    for (const row of purchaseRows) {
      const existing = existingPurchases.find((p) => p.id === row.id);
      if (
        existing &&
        (existing.customerId !== row.customerId ||
          existing.planId !== row.planId)
      )
        report.conflicts.push({
          code: "association_conflict",
          recordId: safeId(row.providerOrderId),
        });
    }
    const eligibleCustomerIds = new Set(eligibleCustomers.map((row) => row.id));
    const emailRecovery = await this.recovery.inspect(
      tx,
      "customer",
      manifest.customers.map((row) => ({
        id: sourceId("customer", row.id),
        plaintext: row.email,
        authoritative: eligibleCustomerIds.has(row.id),
      })),
      scope,
    );
    const keyRecovery = await this.recovery.inspect(
      tx,
      "license",
      manifest.licenses.map((row, index) => ({
        id: licenseRows[index]!.id,
        plaintext: normalizeLicenseKey(row.key),
        authoritative: true,
      })),
      scope,
    );
    report.recovery = {
      missingCustomerEmails: emailRecovery.missing,
      missingLicenseKeys: keyRecovery.missing,
      mismatchedCustomerEmails: emailRecovery.mismatched,
      mismatchedLicenseKeys: keyRecovery.mismatched,
    };
    if (
      report.conflicts.length ||
      emailRecovery.mismatched ||
      keyRecovery.mismatched
    )
      throw new ImportConflictError(report);
    const reconciledLicenseIds = licenseRows.map((row) => row.id);
    const releaseRows = reconciledLicenseIds.length
      ? await tx
          .select()
          .from(legacyActivationReleases)
          .where(
            sql`${legacyActivationReleases.licenseId} in (${uuidValues(reconciledLicenseIds)})`,
          )
      : [];
    for (const [index, row] of eligibleInstances.entries()) {
      const licenseId = licenseRows.find(
        (license) => license.sourceLicenseId === row.licenseId,
      )!.id;
      const activationId = incomingActivationIds[index]!;
      if (
        existingActivations.some(
          (activation) =>
            activation.licenseId !== licenseId &&
            (activation.id === activationId ||
              activation.legacyInstanceId === row.id),
        )
      )
        report.conflicts.push({
          code: "association_conflict",
          recordId: safeId(row.id),
        });
    }
    if (report.conflicts.length) throw new ImportConflictError(report);
    const activationRows = eligibleInstances.map((row) => {
      const licenseId = licenseRows.find(
        (l) => l.sourceLicenseId === row.licenseId,
      )!.id;
      const existing = existingActivations.find(
        (activation) =>
          activation.licenseId === licenseId &&
          activation.legacyInstanceId === row.id,
      );
      const release = releaseRows.find(
        (candidate) =>
          candidate.licenseId === licenseId &&
          candidate.legacyInstanceId === row.id,
      );
      return {
        id: existing?.id ?? sourceId("instance", row.id),
        licenseId,
        deviceIdHash: createHmac(
          "sha256",
          this.configuration.deviceIdHmacPepper,
        )
          .update(`legacy-instance\0${row.id}`)
          .digest("hex"),
        deviceName: row.deviceName,
        legacyInstanceId: row.id,
        activatedAt: new Date(row.activatedAt),
        deactivatedAt: release
          ? (existing?.deactivatedAt ?? release.releasedAt)
          : row.deactivatedAt === null
            ? null
            : new Date(row.deactivatedAt),
        carvdActivatedAt: null,
        carvdDeactivatedAt:
          existing?.carvdDeactivatedAt ?? release?.releasedAt ?? null,
      };
    });
    const providerOwnedActivations = activationRows.filter(
      (row) =>
        !existingActivations.some(
          (existing) =>
            existing.id === row.id &&
            (existing.carvdActivatedAt !== null ||
              existing.carvdDeactivatedAt !== null),
        ),
    );
    report.skipped.activations +=
      activationRows.length - providerOwnedActivations.length;
    // Scope and watermark are explicit. Partial webhooks never infer deletion;
    // native and migrated Carvd activations are permanently outside this authority.
    for (const existing of existingActivations) {
      const license = existingLicenses.find(
        (row) =>
          row.id === existing.licenseId && row.source === manifest.provider,
      );
      if (
        license?.sourceLicenseId &&
        completeIds.has(license.sourceLicenseId) &&
        !staleInstanceIds.has(license.sourceLicenseId) &&
        existing.legacyInstanceId !== null &&
        existing.carvdActivatedAt === null &&
        existing.carvdDeactivatedAt === null &&
        existing.deactivatedAt === null &&
        !eligibleInstances.some(
          (row) =>
            row.licenseId === license.sourceLicenseId &&
            row.id === existing.legacyInstanceId,
        )
      ) {
        providerOwnedActivations.push({
          ...existing,
          legacyInstanceId: existing.legacyInstanceId,
          carvdActivatedAt: null,
          carvdDeactivatedAt: null,
          deactivatedAt: new Date(manifest.instanceSnapshot!.capturedAt),
        });
      }
    }
    const writes = new Set<string>();
    const count = (
      entity: ImportEntity,
      rows: { id: string }[],
      existing: { id: string }[],
    ) => {
      for (const row of rows) {
        const old = existing.find((e) => e.id === row.id);
        if (!old) {
          report.inserted[entity]++;
          writes.add(`${entity}:${row.id}`);
        } else if (
          Object.entries(row).every(
            ([key, value]) =>
              JSON.stringify(value) ===
              JSON.stringify((old as Record<string, unknown>)[key]),
          )
        )
          report.skipped[entity]++;
        else {
          report.updated[entity]++;
          writes.add(`${entity}:${row.id}`);
        }
      }
    };
    count("customers", customerRows, existingCustomers);
    count("purchases", purchaseRows, existingPurchases);
    count("entitlements", grantRows, existingGrants);
    count("licenses", licenseRows, existingLicenses);
    const withdrawnGrants = new Set(
      grantRows
        .filter((grant) => grant.status === "revoked")
        .map((grant) => grant.id),
    );
    const successorAndSiblingUpdates: Record<
      typeof licenses.$inferSelect.status,
      string[]
    > = {
      active: [],
      disabled: [],
      revoked: [],
    };
    const incomingIds = new Set(licenseRows.map((row) => row.id));
    const freshStatuses = new Map(
      manifest.licenses
        .filter((row) => !staleIds.has(row.id))
        .map((row) => [row.id, row.status]),
    );
    const predecessors = new Map(
      existingLicenses.flatMap((row) =>
        row.replacedByLicenseId
          ? [[row.replacedByLicenseId, row] as const]
          : [],
      ),
    );
    for (const current of existingLicenses) {
      if (incomingIds.has(current.id) || current.status === "revoked") continue;
      if (withdrawnGrants.has(current.entitlementId)) {
        successorAndSiblingUpdates.revoked.push(current.id);
        continue;
      }
      // All siblings are locked. A terminal license has exactly one path back
      // to its provider key because the successor FK is unique.
      let root = predecessors.get(current.id);
      if (current.replacedByLicenseId || !root) continue;
      while (predecessors.has(root.id)) root = predecessors.get(root.id)!;
      if (root.source !== manifest.provider || !root.sourceLicenseId) continue;
      // On a native successor only the provider can set disabled. Administrative
      // revocation and order withdrawals are handled above and remain terminal.
      const providerStatus = freshStatuses.get(root.sourceLicenseId);
      if (providerStatus && providerStatus !== current.status)
        successorAndSiblingUpdates[providerStatus].push(current.id);
    }
    report.updated.licenses += Object.values(successorAndSiblingUpdates).reduce(
      (total, ids) => total + ids.length,
      0,
    );
    // Reconcile provider snapshots only until Carvd takes ownership of the instance.
    count("activations", providerOwnedActivations, existingActivations);
    report.ok = true;
    if (mode === "dry-run") return report;
    if (manifest.orders.length) {
      await tx
        .insert(products)
        .values({ id: productId, code: "carvd-studio", name: "Carvd Studio" })
        .onConflictDoNothing();
      await tx
        .insert(plans)
        .values({
          id: planId,
          productId,
          code: "desktop-v1-perpetual",
          billingType: "perpetual",
        })
        .onConflictDoNothing();
    }
    for (const row of customerRows.filter((row) =>
      writes.has(`customers:${row.id}`),
    ))
      await tx
        .insert(customers)
        .values(row)
        .onConflictDoUpdate({
          target: customers.id,
          set: {
            emailHash: row.emailHash,
            displayName: row.displayName,
            updatedAt: new Date(),
          },
        });
    for (const row of purchaseRows.filter((row) =>
      writes.has(`purchases:${row.id}`),
    ))
      await tx
        .insert(purchases)
        .values(row)
        .onConflictDoUpdate({
          target: purchases.id,
          set: {
            status: row.status,
            purchasedAt: row.purchasedAt,
            refundedAt: row.refundedAt,
          },
        });
    for (const row of grantRows.filter((row) =>
      writes.has(`entitlements:${row.id}`),
    ))
      await tx
        .insert(entitlements)
        .values(row)
        .onConflictDoUpdate({
          target: entitlements.id,
          set: {
            status: row.status,
            startsAt: row.startsAt,
            endsAt: row.endsAt,
          },
        });
    for (const row of licenseRows.filter((row) =>
      writes.has(`licenses:${row.id}`),
    ))
      await tx
        .insert(licenses)
        .values(row)
        .onConflictDoUpdate({
          target: licenses.id,
          set: {
            status: row.status,
            activationLimit: row.activationLimit,
            keyLastFour: row.keyLastFour,
            keySuffixSafe: row.keySuffixSafe,
            createdAt: row.createdAt,
            sourceUpdatedAt: row.sourceUpdatedAt,
            updatedAt: new Date(),
          },
        });
    for (const row of emailRecovery.writes.values())
      await this.recovery.store(tx, "customer", row.id, row.plaintext);
    for (const row of keyRecovery.writes.values())
      await this.recovery.store(tx, "license", row.id, row.plaintext);
    report.recovery.missingCustomerEmails -= emailRecovery.backfills;
    report.recovery.missingLicenseKeys -= keyRecovery.backfills;
    for (const status of ["active", "disabled", "revoked"] as const) {
      const ids = successorAndSiblingUpdates[status];
      if (ids.length)
        await tx
          .update(licenses)
          .set({ status, updatedAt: new Date() })
          .where(sql`${licenses.id} in (${uuidValues(ids)})`);
    }
    for (const row of providerOwnedActivations.filter((row) =>
      writes.has(`activations:${row.id}`),
    )) {
      if (existingActivations.some((existing) => existing.id === row.id)) {
        await tx
          .update(activations)
          .set({
            deviceIdHash: row.deviceIdHash,
            deviceName: row.deviceName,
            legacyInstanceId: row.legacyInstanceId,
            activatedAt: row.activatedAt,
            deactivatedAt: row.deactivatedAt,
            carvdDeactivatedAt: row.carvdDeactivatedAt,
          })
          .where(
            and(
              eq(activations.id, row.id),
              isNull(activations.carvdActivatedAt),
              isNull(activations.carvdDeactivatedAt),
            ),
          );
      } else {
        await tx
          .insert(activations)
          .values(row)
          .onConflictDoNothing({
            target: [activations.licenseId, activations.legacyInstanceId],
          });
      }
    }
    if (manifest.instanceSnapshot) {
      const freshCompleteIds = [...completeIds].filter(
        (id) => !staleInstanceIds.has(id),
      );
      if (freshCompleteIds.length)
        await tx
          .update(licenses)
          .set({
            sourceInstancesUpdatedAt: manifest.instanceSnapshot.capturedAt,
          })
          .where(
            and(
              eq(licenses.source, manifest.provider),
              sql`${licenses.sourceLicenseId} in (${textValues(freshCompleteIds)})`,
            ),
          );
    }
    return report;
  }

  async applyProviderEvent(
    event: ProviderLicenseEvent,
  ): Promise<ProviderEventResult> {
    return this.access.get().transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('carvd-commerce'))`,
      );
      const inserted = await tx
        .insert(providerEvents)
        .values({
          provider: event.provider,
          eventFingerprint: event.eventFingerprint,
          eventType: event.eventType,
          resourceId: event.resourceId,
          payloadSha256: event.payloadSha256,
          receivedAt: event.receivedAt,
        })
        .onConflictDoNothing({
          target: [providerEvents.provider, providerEvents.eventFingerprint],
        })
        .returning();
      if (!inserted.length) return { processed: false };
      if (event.mutation.type === "upsert") {
        if (event.provider !== event.mutation.manifest.provider)
          throw new Error("provider_mismatch");
        if (event.mutation.manifest.instanceSnapshot !== undefined)
          throw new Error("webhook_snapshot_must_be_partial");
        await this.reconcile(tx, event.mutation.manifest, "apply", "event");
      } else {
        const purchase = (
          await tx
            .select()
            .from(purchases)
            .where(
              and(
                eq(purchases.provider, event.provider),
                eq(purchases.providerOrderId, event.mutation.providerOrderId),
              ),
            )
        )[0];
        if (!purchase) throw new Error("purchase_not_found");
        const grants = await tx
          .select()
          .from(entitlements)
          .where(
            and(
              eq(entitlements.sourceType, "purchase"),
              eq(entitlements.sourceId, purchase.id),
            ),
          );
        if (grants.length) {
          const grantIds = grants.map((g) => g.id);
          await tx
            .select()
            .from(licenses)
            .where(inArray(licenses.entitlementId, grantIds))
            .for("update");
          await tx
            .update(licenses)
            .set({ status: "revoked", updatedAt: event.mutation.at })
            .where(inArray(licenses.entitlementId, grantIds));
          await tx
            .update(entitlements)
            .set({ status: "revoked" })
            .where(inArray(entitlements.id, grantIds));
        }
        await tx
          .update(purchases)
          .set({ status: "refunded", refundedAt: event.mutation.at })
          .where(eq(purchases.id, purchase.id));
      }
      await tx
        .update(providerEvents)
        .set({ processedAt: new Date() })
        .where(eq(providerEvents.id, inserted[0]!.id));
      return { processed: true };
    });
  }
}
