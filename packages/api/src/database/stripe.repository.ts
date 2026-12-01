import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createHash, createHmac } from "node:crypto";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { Configuration } from "../config/configuration";
import {
  intentId,
  objectId,
  paidLine,
  stripeId,
  type PaymentChange,
} from "../commerce/stripe/stripe-events";
import { settlementIdentityHmac } from "../affiliates/referral-token.service";
import { AdminRepository } from "./admin.repository";
import {
  DRIZZLE_DATABASE,
  type DatabaseAccess,
  type DatabaseTransaction,
} from "./database.provider";
import { RecoveryRepository, customerEmailHmac } from "./recovery.repository";
import {
  affiliateSettlementJobs,
  customers,
  deliveryOutbox,
  entitlements,
  licenses,
  plans,
  products,
  providerEvents,
  purchases,
  stripePurchaseIntents as intents,
  stripeDisputes,
} from "./schema";

export abstract class CheckoutAttribution {
  abstract resolve(
    tx: DatabaseTransaction,
    token: string | undefined,
  ): Promise<string | null>;
  abstract processIntent(intentId: string): Promise<unknown>;
}
type Intent = typeof intents.$inferSelect;
type Receipt = {
  eventId: string;
  type: string;
  resource: string;
  sha: string;
  date: Date;
};
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
@Injectable()
export class StripeRepository {
  private readonly logger = new Logger(StripeRepository.name);
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly access: DatabaseAccess,
    @Inject(Configuration) private readonly config: Configuration,
    @Inject(CheckoutAttribution)
    private readonly attribution: CheckoutAttribution,
    @Inject(AdminRepository) private readonly issuance: AdminRepository,
    @Inject(RecoveryRepository) private readonly recovery: RecoveryRepository,
  ) {}

  async reserve(
    key: string,
    token: string | undefined,
    address: string,
    mapping: Configuration["stripeOffering"],
    hasExplicitReferral = token !== undefined,
  ) {
    const idempotencyHash = digest(key.toLowerCase());
    const requestInput = JSON.stringify([
      "desktop-v1-perpetual",
      token ?? null,
    ]);
    const requestHash = createHmac("sha256", this.config.licenseKeyHmacPepper)
      .update("stripe-checkout-request\0")
      .update(requestInput)
      .digest("hex");
    const scope = createHmac("sha256", this.config.licenseKeyHmacPepper)
      .update("checkout-rate\0" + address)
      .digest("hex");
    const reserved = await this.access.get().transaction(async (tx) => {
      const admitted = await tx.execute(sql`
        insert into stripe_checkout_limits(scope,window_start,attempts) values (${scope},statement_timestamp(),1)
        on conflict(scope) do update set
          attempts=case when stripe_checkout_limits.window_start<=statement_timestamp()-interval '1 minute' then 1 else stripe_checkout_limits.attempts+1 end,
          window_start=case when stripe_checkout_limits.window_start<=statement_timestamp()-interval '1 minute' then statement_timestamp() else stripe_checkout_limits.window_start end
        where stripe_checkout_limits.attempts<20 or stripe_checkout_limits.window_start<=statement_timestamp()-interval '1 minute'
        returning scope`);
      if (!admitted.rowCount)
        throw new HttpException("checkout_rate_limited", 429);
      await tx.execute(
        sql`delete from stripe_checkout_limits where scope in (select scope from stripe_checkout_limits where window_start<statement_timestamp()-interval '2 minutes' limit 16 for update skip locked)`,
      );
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${idempotencyHash},9))`,
      );
      const [prior] = await tx
        .select()
        .from(intents)
        .where(eq(intents.idempotencyHash, idempotencyHash));
      if (prior) {
        // An ambient cookie may change or expire while the buyer is at Stripe. A retry
        // keeps the original attribution; explicit request inputs must still match.
        if (
          hasExplicitReferral &&
          prior.requestHash !== requestHash &&
          (prior.allowPromotionCodes ||
            prior.requestHash !== digest(requestInput))
        )
          return null;
        if (prior.offerUnitAmount !== null && prior.offerCurrency !== null)
          return prior;
        // Intents created before 0010 have no amount snapshot. Backfill only from
        // an identical reviewed mapping. Paid historical sessions can still fulfill.
        if (
          prior.offerPrice !== mapping.price ||
          prior.offerProduct !== mapping.product
        )
          return null;
        const [upgraded] = await tx
          .update(intents)
          .set({
            offerUnitAmount: mapping.unitAmount,
            offerCurrency: mapping.currency,
          })
          .where(eq(intents.id, prior.id))
          .returning();
        return upgraded!;
      }
      let attributionId: string | null = null;
      if (token) {
        try {
          attributionId = await tx.transaction((referralTx) =>
            this.attribution.resolve(referralTx, token),
          );
        } catch {
          this.logger.warn("Checkout referral lookup failed.");
        }
      }
      const [intent] = await tx
        .insert(intents)
        .values({
          idempotencyHash,
          requestHash,
          attributionId,
          allowPromotionCodes: true,
          offerPrice: mapping.price,
          offerProduct: mapping.product,
          offerUnitAmount: mapping.unitAmount,
          offerCurrency: mapping.currency,
          siteOrigin: mapping.origin,
        })
        .returning();
      return intent!;
    });
    // The admission counter commits even when the request conflicts with a prior intent.
    if (!reserved) throw new ConflictException();
    return reserved;
  }
  async checkoutStatus(key: string) {
    const [intent] = await this.access
      .get()
      .select({ status: intents.status })
      .from(intents)
      .where(eq(intents.idempotencyHash, digest(key.toLowerCase())));
    return intent;
  }
  async bindSession(id: string, sessionId: string) {
    const rows = await this.access
      .get()
      .update(intents)
      .set({ sessionId })
      .where(
        and(
          eq(intents.id, id),
          or(isNull(intents.sessionId), eq(intents.sessionId, sessionId)),
        ),
      )
      .returning({ id: intents.id });
    if (!rows.length) throw new ConflictException();
  }
  async wasProcessed(id: string) {
    const rows = await this.access
      .get()
      .select({ id: providerEvents.id })
      .from(providerEvents)
      .where(
        and(
          eq(providerEvents.provider, "stripe"),
          eq(providerEvents.eventFingerprint, id),
        ),
      );
    return rows.length > 0;
  }

  async adjustmentVersion(id: string) {
    const [intent] = await this.access
      .get()
      .select({ version: intents.adjustmentVersion })
      .from(intents)
      .where(eq(intents.id, id));
    if (!intent) throw new ServiceUnavailableException();
    return intent.version;
  }
  async apply(
    receipt: Receipt,
    session: Stripe.Checkout.Session,
    change: PaymentChange,
  ) {
    const pendingIntent = await this.access.get().transaction(async (tx) => {
      // Share the legacy reconciliation/replacement lock so customer linking and license
      // state changes see any just-committed import or replacement.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('carvd-commerce'))`,
      );
      const [intent] = await tx
        .select()
        .from(intents)
        .where(eq(intents.id, intentId(session)!))
        .for("update");
      if (!intent) throw new ServiceUnavailableException();
      const [marker] = await tx
        .insert(providerEvents)
        .values({
          provider: "stripe",
          eventFingerprint: receipt.eventId,
          eventType: receipt.type,
          resourceId: receipt.resource,
          payloadSha256: receipt.sha,
          processedAt: new Date(),
        })
        .onConflictDoNothing({
          target: [providerEvents.provider, providerEvents.eventFingerprint],
        })
        .returning({ id: providerEvents.id });
      if (!marker) return;
      const sessionId = stripeId(session.id);
      if (intent.sessionId && intent.sessionId !== sessionId)
        throw new BadRequestException();
      const payment = session.payment_intent;
      const paymentId = payment ? stripeId(objectId(payment)) : null;
      if (intent.paymentId && intent.paymentId !== paymentId)
        throw new BadRequestException();
      const update: Partial<typeof intents.$inferInsert> = { sessionId };
      let buyer: { tag: string; customerId: string } | undefined;
      if (paymentId) update.paymentId = paymentId;
      if (change.kind !== "checkout") {
        if (!payment || typeof payment === "string" || !payment.latest_charge)
          throw new ServiceUnavailableException();
        if (
          change.payment !== paymentId ||
          change.charge !== objectId(payment.latest_charge)
        )
          throw new BadRequestException();
        // A competing webhook may have committed after this provider read began.
        // Retry from Stripe on a fresh revision, including for same-second events.
        if (intent.adjustmentVersion !== change.version)
          throw new ServiceUnavailableException();
        update.adjustmentVersion = change.version + 1;
        if (change.kind === "refund") {
          if (
            change.currency !== payment.currency ||
            change.refunded > payment.amount_received
          )
            throw new BadRequestException();
          update.refundedAmount = change.refunded;
          update.fullyRefundedAt =
            change.refunded > 0 && change.refunded === payment.amount_received
              ? change.lastRefundAt
              : null;
        } else {
          const saved = await tx
            .insert(stripeDisputes)
            .values({
              id: change.dispute,
              intentId: intent.id,
              state: change.state,
            })
            .onConflictDoUpdate({
              target: stripeDisputes.id,
              set: { state: change.state },
              setWhere: eq(stripeDisputes.intentId, intent.id),
            })
            .returning({ id: stripeDisputes.id });
          if (!saved.length) throw new BadRequestException();
        }
      } else if (
        change.expectsPaid &&
        ["paid", "no_payment_required"].includes(session.payment_status)
      ) {
        const paid = paidLine(session, intent.offerPrice, intent.offerProduct);
        if (
          paid.total === 0 &&
          (receipt.type !== "checkout.session.completed" ||
            !intent.allowPromotionCodes ||
            intent.offerUnitAmount !== session.amount_subtotal ||
            intent.offerCurrency !== session.currency)
        )
          throw new BadRequestException();
        if (!intent.purchaseId) {
          const fulfilled = await this.fulfill(
            tx,
            paid,
            sessionId,
            receipt.date,
          );
          update.purchaseId = fulfilled.purchaseId;
          buyer = {
            customerId: fulfilled.customerId,
            tag: settlementIdentityHmac(
              this.config.licenseKeyHmacPepper,
              digest(paid.email.trim().toLowerCase()),
            ),
          };
          update.netAmount = paid.net;
          update.totalAmount = paid.total;
          update.currency = paid.currency;
          update.status = "fulfilled";
        }
      } else if (change.failed && !intent.purchaseId) update.status = "failed";
      const [current] = await tx
        .update(intents)
        .set(update)
        .where(eq(intents.id, intent.id))
        .returning();
      const disputed = current!.purchaseId
        ? await this.reconcile(tx, current!)
        : (
            await tx
              .select()
              .from(stripeDisputes)
              .where(eq(stripeDisputes.intentId, intent.id))
          ).some((d) => d.state === "open" || d.state === "lost");
      const sale = !intent.purchaseId && Boolean(current!.purchaseId);
      if (!sale && change.kind === "checkout") return;
      const coupons = sale
        ? (session.discounts ?? []).map(
            ({ coupon, promotion_code: promotion }) =>
              objectId(coupon) ??
              (promotion &&
              typeof promotion !== "string" &&
              promotion.promotion.type === "coupon"
                ? objectId(promotion.promotion.coupon ?? null)
                : undefined) ??
              "",
          )
        : [];
      // Persist financial observation with its receipt. Accounting executes only after
      // this transaction has committed the buyer's access and delivery outbox.
      const identity =
        current!.totalAmount &&
        (intent.attributionId || (coupons.length === 1 && coupons[0]))
          ? buyer
          : undefined;
      await tx.insert(affiliateSettlementJobs).values({
        receiptId: marker.id,
        intentId: intent.id,
        sale,
        buyerTag: identity?.tag,
        buyerCustomerId: identity?.customerId,
        coupons,
        refunded: sale ? 0 : current!.refundedAmount,
        disputed: sale ? false : disputed,
        source: {
          category: sale ? "sale" : change.kind,
          eventId: receipt.eventId,
          resource: receipt.resource,
          ...(change.kind === "refund" ? { refundIds: change.refundIds } : {}),
        },
      });
      return current!.purchaseId ? intent.id : undefined;
    });
    if (pendingIntent) {
      try {
        await this.attribution.processIntent(pendingIntent);
      } catch {
        this.logger.warn("Affiliate accounting remains queued.");
      }
    }
  }

  private async fulfill(
    tx: DatabaseTransaction,
    paid: ReturnType<typeof paidLine>,
    sessionId: string,
    date: Date,
  ) {
    const emailHash = customerEmailHmac(
      paid.email,
      this.config.licenseKeyHmacPepper,
    );
    // A historical import can contain ambiguous email matches. Only link an
    // unambiguous customer, and never reassign an existing Stripe customer ID.
    let owner = paid.customerId
      ? (
          await tx
            .select()
            .from(customers)
            .where(eq(customers.stripeCustomerId, paid.customerId))
        )[0]
      : undefined;
    if (!owner) {
      const candidates = await tx
        .select()
        .from(customers)
        .where(eq(customers.emailHash, emailHash))
        .limit(2);
      if (
        candidates.length === 1 &&
        (!paid.customerId || !candidates[0]!.stripeCustomerId)
      )
        owner = candidates[0];
    }
    if (!owner) {
      [owner] = await tx
        .insert(customers)
        .values({
          emailHash,
          displayName: "Stripe customer",
          stripeCustomerId: paid.customerId,
        })
        .returning();
    } else if (
      owner.emailHash !== emailHash ||
      (!owner.stripeCustomerId && paid.customerId)
    ) {
      await tx
        .update(customers)
        .set({
          emailHash,
          stripeCustomerId: paid.customerId ?? owner.stripeCustomerId,
          updatedAt: new Date(),
        })
        .where(eq(customers.id, owner.id));
    }
    await this.recovery.store(tx, "customer", owner!.id, paid.email);
    await tx
      .insert(products)
      .values({ code: "carvd-studio", name: "Carvd Studio" })
      .onConflictDoNothing({ target: products.code });
    const [product] = await tx
      .select()
      .from(products)
      .where(eq(products.code, "carvd-studio"));
    const planCode = "desktop-v1-perpetual";
    await tx
      .insert(plans)
      .values({
        productId: product!.id,
        code: planCode,
        billingType: "perpetual",
      })
      .onConflictDoNothing({ target: plans.code });
    const [plan] = await tx
      .select()
      .from(plans)
      .where(
        and(
          eq(plans.code, planCode),
          eq(plans.productId, product!.id),
          eq(plans.billingType, "perpetual"),
        ),
      );
    if (!plan) throw new ServiceUnavailableException();
    const [purchase] = await tx
      .insert(purchases)
      .values({
        customerId: owner!.id,
        planId: plan.id,
        provider: "stripe",
        providerOrderId: sessionId,
        status: "paid",
        purchasedAt: date,
      })
      .returning({ id: purchases.id });
    const [grant] = await tx
      .insert(entitlements)
      .values({
        customerId: owner!.id,
        sourceType: "purchase",
        sourceId: purchase!.id,
        code: "desktop_v1",
        status: "active",
      })
      .returning({ id: entitlements.id });
    const licenseId = await this.issuance.issuePurchasedLicense(
      tx,
      { customerId: owner!.id, entitlementId: grant!.id, activationLimit: 3 },
      purchase!.id,
    );
    await tx
      .insert(deliveryOutbox)
      .values({ licenseId, recipientHash: emailHash });
    return { purchaseId: purchase!.id, customerId: owner!.id };
  }

  private async reconcile(tx: DatabaseTransaction, intent: Intent) {
    const disputes = await tx
      .select({ state: stripeDisputes.state })
      .from(stripeDisputes)
      .where(eq(stripeDisputes.intentId, intent.id));
    const full =
      intent.totalAmount !== null &&
      intent.totalAmount > 0 &&
      intent.refundedAmount >= intent.totalAmount;
    const lost = disputes.some((d) => d.state === "lost");
    const open = disputes.some((d) => d.state === "open");
    const withdrawn = full || lost;
    const [purchase] = await tx
      .update(purchases)
      .set({
        status: full ? "refunded" : open || lost ? "disputed" : "paid",
        refundedAt: full ? intent.fullyRefundedAt : null,
      })
      .where(eq(purchases.id, intent.purchaseId!))
      .returning({ id: purchases.id });
    const [grant] = await tx
      .select({ id: entitlements.id })
      .from(entitlements)
      .where(
        and(
          eq(entitlements.sourceType, "purchase"),
          eq(entitlements.sourceId, purchase!.id),
          eq(entitlements.code, "desktop_v1"),
        ),
      );
    if (!grant) throw new ServiceUnavailableException();
    // Activation locks its license before sharing the grant. Update every current
    // license first, including replacements whose issuance source is manual.
    await tx
      .update(licenses)
      .set({
        status: withdrawn ? "revoked" : open ? "disabled" : "active",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(licenses.entitlementId, grant.id),
          isNull(licenses.adminRevokedAt),
          isNull(licenses.replacedByLicenseId),
        ),
      );
    await tx
      .update(entitlements)
      .set({ status: withdrawn ? "revoked" : open ? "suspended" : "active" })
      .where(eq(entitlements.id, grant.id));
    return open || lost;
  }
}
