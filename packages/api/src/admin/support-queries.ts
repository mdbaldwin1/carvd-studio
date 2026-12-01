import { operationalSummary } from "./operational-summary";
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { isISO8601, isUUID } from "class-validator";
import type { PgColumn } from "drizzle-orm/pg-core";
import { and, desc, eq, exists, gt, sql, type SQL } from "drizzle-orm";
import { Configuration } from "../config/configuration";
import {
  DRIZZLE_DATABASE,
  type DatabaseAccess,
} from "../database/database.provider";
import {
  attributionAmounts,
  chargeToMinorUnits,
  currencyExponent,
} from "../affiliates/commission.service";
import { customerEmailHmac } from "../database/recovery.repository";
import {
  activations,
  certificateIssuances,
  stripePurchaseIntents,
  adminAuditEvents,
  customers,
  entitlements,
  licenses,
  purchases,
  affiliateSales,
} from "../database/schema";
import {
  type CustomerSearchDto,
  type PageDto,
  type HistoryPageDto,
  pageOf,
} from "./dto/support.dto";

// Keep PostgreSQL's full microseconds across pages; a JavaScript Date loses the last three digits.
const historyTimestamp = (column: PgColumn) =>
  sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
function earlierThan(page: HistoryPageDto, time: PgColumn, id: PgColumn) {
  if (page.cursor === undefined) return undefined;
  const [at, after, extra] = page.cursor.split("_");
  if (
    !at ||
    !after ||
    extra !== undefined ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(at) ||
    at.startsWith("0000") ||
    !isISO8601(at, { strict: true }) ||
    !isUUID(after)
  )
    throw new BadRequestException();
  return sql`(${time}, ${id}) < (${at}::timestamptz, ${after}::uuid)`;
}

const customerColumns = {
  id: customers.id,
  // Imported names may contain an address. Keep it out of every ordinary projection.
  displayName: sql<string>`case when strpos(${customers.displayName}, '@') > 0 then '' else ${customers.displayName} end`,
  createdAt: customers.createdAt,
};
const licenseColumns = {
  id: licenses.id,
  customerId: licenses.customerId,
  entitlementId: licenses.entitlementId,
  keyLastFour: sql<
    string | null
  >`case when ${licenses.keySuffixSafe} then ${licenses.keyLastFour} end`,
  activationLimit: licenses.activationLimit,
  status: licenses.status,
  source: licenses.source,
  replacedByLicenseId: licenses.replacedByLicenseId,
  createdAt: licenses.createdAt,
};

@Injectable()
export class SupportQueries {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly access: DatabaseAccess,
    @Inject(Configuration) private readonly config: Configuration,
  ) {}
  summary() {
    return operationalSummary(this.access.get());
  }
  async customers(page: PageDto, search?: CustomerSearchDto) {
    const db = this.access.get(),
      limit = page.limit ?? 25;
    const filters: SQL[] = [];
    if (page.cursor) filters.push(gt(customers.id, page.cursor));
    if (search) {
      const { email, customerId, provider, providerOrderId, licenseSuffix } =
        search;
      if (
        (!email && !customerId && !providerOrderId) ||
        Boolean(provider) !== Boolean(providerOrderId)
      )
        throw new BadRequestException();
      if (email)
        filters.push(
          eq(
            customers.emailHash,
            customerEmailHmac(email, this.config.licenseKeyHmacPepper),
          ),
        );
      if (customerId) filters.push(eq(customers.id, customerId));
      const matchingSuffix = licenseSuffix
        ? and(
            eq(licenses.customerId, customers.id),
            eq(licenses.keyLastFour, licenseSuffix),
            eq(licenses.keySuffixSafe, true),
          )
        : undefined;
      if (provider && providerOrderId) {
        const orderLicense = matchingSuffix
          ? exists(
              db
                .select({ id: licenses.id })
                .from(licenses)
                .innerJoin(
                  entitlements,
                  eq(entitlements.id, licenses.entitlementId),
                )
                .where(
                  and(
                    matchingSuffix,
                    eq(entitlements.sourceType, "purchase"),
                    eq(entitlements.sourceId, purchases.id),
                  ),
                ),
            )
          : undefined;
        filters.push(
          exists(
            db
              .select({ id: purchases.id })
              .from(purchases)
              .where(
                and(
                  eq(purchases.customerId, customers.id),
                  eq(purchases.provider, provider),
                  eq(purchases.providerOrderId, providerOrderId),
                  orderLicense,
                ),
              ),
          ),
        );
      } else if (matchingSuffix) {
        filters.push(
          exists(
            db.select({ id: licenses.id }).from(licenses).where(matchingSuffix),
          ),
        );
      }
    }
    const rows = await db
      .select(customerColumns)
      .from(customers)
      .where(and(...filters))
      .orderBy(customers.id)
      .limit(limit + 1);
    return pageOf(rows, limit);
  }
  async customer(id: string) {
    const [row] = await this.access
      .get()
      .select(customerColumns)
      .from(customers)
      .where(eq(customers.id, id));
    if (!row) throw new NotFoundException();
    return row;
  }
  async licenses(page: PageDto, customerId?: string) {
    const limit = page.limit ?? 25;
    const rows = await this.access
      .get()
      .select(licenseColumns)
      .from(licenses)
      .where(
        and(
          customerId ? eq(licenses.customerId, customerId) : undefined,
          page.cursor ? gt(licenses.id, page.cursor) : undefined,
        ),
      )
      .orderBy(licenses.id)
      .limit(limit + 1);
    return pageOf(rows, limit);
  }
  async certificates(customerId: string, page: HistoryPageDto) {
    await this.customer(customerId);
    const limit = page.limit ?? 25;
    const c = certificateIssuances;
    const rows = await this.access
      .get()
      .select({
        id: c.id,
        activationId: c.activationId,
        licenseId: activations.licenseId,
        issuedAt: historyTimestamp(c.issuedAt),
      })
      .from(c)
      .innerJoin(activations, eq(activations.id, c.activationId))
      .innerJoin(licenses, eq(licenses.id, activations.licenseId))
      .where(
        and(
          eq(licenses.customerId, customerId),
          earlierThan(page, c.issuedAt, c.id),
        ),
      )
      .orderBy(desc(c.issuedAt), desc(c.id))
      .limit(limit + 1);
    return pageOf(rows, limit, (row) => row.issuedAt + "_" + row.id);
  }
  async audit(page: HistoryPageDto, customerId?: string) {
    if (customerId) await this.customer(customerId);
    const db = this.access.get(),
      limit = page.limit ?? 25,
      a = adminAuditEvents;
    const scope = customerId
      ? sql`(
      (${a.targetType}='customer' and ${a.targetId}=${customerId}::uuid) or
      (${a.targetType}='license' and ${a.targetId} in (select id from licenses where customer_id=${customerId}::uuid)) or
      (${a.targetType}='device' and ${a.targetId} in (select d.id from activations d join licenses l on l.id=d.license_id where l.customer_id=${customerId}::uuid))
    )`
      : undefined;
    const rows = await db
      .select({
        id: a.id,
        actorId: a.actorId,
        action: a.action,
        targetType: a.targetType,
        targetId: a.targetId,
        requestId: a.requestId,
        createdAt: historyTimestamp(a.createdAt),
        metadata: a.metadata,
      })
      .from(a)
      .where(and(scope, earlierThan(page, a.createdAt, a.id)))
      .orderBy(desc(a.createdAt), desc(a.id))
      .limit(limit + 1);
    // The database check constraint restricts metadata to each command's explicit fields.
    return pageOf(rows, limit, (row) => row.createdAt + "_" + row.id);
  }
  async section(customerId: string, section: string, page: PageDto) {
    await this.customer(customerId);
    const db = this.access.get(),
      limit = page.limit ?? 25;
    switch (section) {
      case "licenses":
        return this.licenses(page, customerId);
      case "purchases": {
        const rows = await db
          .select({
            id: purchases.id,
            planId: purchases.planId,
            provider: purchases.provider,
            providerOrderId: purchases.providerOrderId,
            status: purchases.status,
            purchasedAt: purchases.purchasedAt,
            refundedAt: purchases.refundedAt,
            settlement: {
              refunded: stripePurchaseIntents.refundedAmount,
              total: stripePurchaseIntents.totalAmount,
              currency: stripePurchaseIntents.currency,
            },
            affiliateAttribution: {
              affiliateId: affiliateSales.affiliateId,
              evidence: affiliateSales.evidence,
              details: affiliateSales.evidenceDetails,
              version: affiliateSales.version,
              eligibility: affiliateSales.eligibility,
              rateBps: affiliateSales.rateBps,
              windowDays: affiliateSales.windowDays,
              holdDays: affiliateSales.holdDays,
              basis: affiliateSales.basis,
              currency: affiliateSales.currency,
              currencyExponent: affiliateSales.exponent,
              netCharge: sql<string>`${affiliateSales.net}::text`,
              totalCharge: sql<string>`${affiliateSales.total}::text`,
              maturesAt: affiliateSales.maturesAt,
            },
          })
          .from(purchases)
          .leftJoin(
            stripePurchaseIntents,
            and(
              eq(purchases.provider, "stripe"),
              eq(stripePurchaseIntents.purchaseId, purchases.id),
            ),
          )
          .leftJoin(affiliateSales, eq(affiliateSales.purchaseId, purchases.id))
          .where(
            and(
              eq(purchases.customerId, customerId),
              page.cursor ? gt(purchases.id, page.cursor) : undefined,
            ),
          )
          .orderBy(purchases.id)
          .limit(limit + 1);
        return pageOf(
          rows.map(({ settlement, ...row }) => ({
            ...row,
            refund:
              settlement?.currency && settlement.total !== null
                ? {
                    state:
                      settlement.refunded === 0
                        ? "none"
                        : settlement.refunded === settlement.total
                          ? "full"
                          : "partial",
                    amountMinor: chargeToMinorUnits(
                      settlement.currency,
                      BigInt(settlement.refunded),
                    ),
                    currency: settlement.currency.toUpperCase(),
                    currencyExponent: currencyExponent(settlement.currency),
                  }
                : null,
            affiliateAttribution: row.affiliateAttribution
              ? attributionAmounts(row.affiliateAttribution)
              : null,
          })),
          limit,
        );
      }
      case "entitlements":
        return pageOf(
          await db
            .select({
              id: entitlements.id,
              code: entitlements.code,
              status: entitlements.status,
              sourceType: entitlements.sourceType,
              sourceId: entitlements.sourceId,
              startsAt: entitlements.startsAt,
              endsAt: entitlements.endsAt,
            })
            .from(entitlements)
            .where(
              and(
                eq(entitlements.customerId, customerId),
                page.cursor ? gt(entitlements.id, page.cursor) : undefined,
              ),
            )
            .orderBy(entitlements.id)
            .limit(limit + 1),
          limit,
        );
      case "devices":
        return pageOf(
          await db
            .select({
              id: activations.id,
              licenseId: activations.licenseId,
              deviceName: activations.deviceName,
              activatedAt: activations.activatedAt,
              deactivatedAt: activations.deactivatedAt,
            })
            .from(activations)
            .innerJoin(licenses, eq(licenses.id, activations.licenseId))
            .where(
              and(
                eq(licenses.customerId, customerId),
                page.cursor ? gt(activations.id, page.cursor) : undefined,
              ),
            )
            .orderBy(activations.id)
            .limit(limit + 1),
          limit,
        );
      default:
        throw new NotFoundException();
    }
  }
}
