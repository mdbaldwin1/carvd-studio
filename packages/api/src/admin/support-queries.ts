import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { and, eq, exists, gt, sql, type SQL } from "drizzle-orm";
import { Configuration } from "../config/configuration";
import {
  DRIZZLE_DATABASE,
  type DatabaseAccess,
} from "../database/database.provider";
import { attributionAmounts } from "../affiliates/commission.service";
import { customerEmailHmac } from "../database/recovery.repository";
import {
  activations,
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
  pageOf,
} from "./dto/support.dto";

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
  async summary() {
    const counts = await this.access.get().execute<{
      customers: number;
      purchases: number;
      activeLicenses: number;
      revokedLicenses: number;
      activeDevices: number;
      missingLicenseKeys: number;
      missingCustomerEmails: number;
    }>(sql`select
      (select count(*)::int from customers) as customers,
      (select count(*)::int from purchases) as purchases,
      (select count(*)::int from licenses where status='active') as "activeLicenses",
      (select count(*)::int from licenses where status='revoked') as "revokedLicenses",
      (select count(*)::int from activations where deactivated_at is null) as "activeDevices",
      (select count(*)::int from licenses l where not exists(select 1 from license_secrets s where s.license_id=l.id)) as "missingLicenseKeys",
      (select count(*)::int from customers c where not exists(select 1 from customer_secrets s where s.customer_id=c.id)) as "missingCustomerEmails"`);
    return counts.rows[0]!;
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
  async audit(page: PageDto, customerId?: string) {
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
        createdAt: a.createdAt,
        metadata: a.metadata,
      })
      .from(a)
      .where(and(scope, page.cursor ? gt(a.id, page.cursor) : undefined))
      .orderBy(a.id)
      .limit(limit + 1);
    // The database check constraint restricts metadata to each command's explicit fields.
    return pageOf(rows, limit);
  }
  async section(customerId: string, section: string, page: PageDto) {
    await this.customer(customerId);
    const db = this.access.get(),
      limit = page.limit ?? 25;
    switch (section) {
      case "licenses":
        return this.licenses(page, customerId);
      case "audit":
        return this.audit(page, customerId);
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
          rows.map((row) => ({
            ...row,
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
