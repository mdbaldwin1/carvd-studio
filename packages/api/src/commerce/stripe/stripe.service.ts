import {
  BadRequestException,
  NotFoundException,
  HttpException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import type Stripe from "stripe";
import { CheckoutConflict } from "./checkout-conflict";
import { createHash } from "node:crypto";
import { Configuration } from "../../config/configuration";
import { StripeRepository } from "../../database/stripe.repository";
import { StripeClient } from "./stripe.client";
import {
  currentAdjustment,
  intentId,
  stripeId,
  translate,
  validateOffer,
} from "./stripe-events";

export const desktopOffering = "desktop-v1-perpetual";
const digest = (s: string | Buffer) =>
  createHash("sha256").update(s).digest("hex");
function validateKey(key: string | undefined): asserts key is string {
  if (!key || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(key))
    throw new BadRequestException();
}
function checkSessionIdentity(
  session: Stripe.Checkout.Session,
  expectedIntent: string,
  live: boolean,
) {
  stripeId(session.id);
  if (
    session.livemode !== live ||
    session.mode !== "payment" ||
    intentId(session) !== expectedIntent
  )
    throw new ServiceUnavailableException();
}
function payableUrl(session: Stripe.Checkout.Session) {
  const payment = session.payment_intent;
  if (
    session.status === "expired" &&
    session.payment_status === "unpaid" &&
    (payment === null ||
      (typeof payment === "object" && payment.status === "canceled"))
  )
    throw new CheckoutConflict("restart");
  if (
    session.status !== "open" ||
    session.payment_status !== "unpaid" ||
    !session.url
  )
    throw new CheckoutConflict("observe");
  const url = new URL(session.url);
  if (
    url.origin !== "https://checkout.stripe.com" ||
    url.username ||
    url.password
  )
    throw new ServiceUnavailableException();
  return session.url;
}
@Injectable()
export class StripeService {
  constructor(
    @Inject(Configuration) private readonly config: Configuration,
    @Inject(StripeRepository) private readonly repo: StripeRepository,
    @Inject(StripeClient) private readonly client: StripeClient,
  ) {}
  async status(key: string | undefined) {
    validateKey(key);
    const row = await this.repo.checkoutStatus(key);
    if (!row) throw new NotFoundException();
    return row;
  }
  async checkout(
    key: string | undefined,
    token: string | undefined,
    address: string,
    hasExplicitReferral = token !== undefined,
  ) {
    validateKey(key);
    try {
      const intent = await this.repo.reserve(
        key,
        token,
        address,
        this.config.stripeOffering,
        hasExplicitReferral,
      );
      if (intent.purchaseId) throw new CheckoutConflict("observe");
      // After Stripe's idempotency window, an unbound creation may have reached
      // the provider. Only a positively identified, expired session can restart.
      if (
        !intent.sessionId &&
        Date.now() - intent.createdAt.getTime() > 23 * 3600 * 1000
      )
        throw new CheckoutConflict("observe");
      const live = this.config.deploymentEnvironment === "production";
      let existingUrl: string | undefined;
      if (intent.sessionId) {
        const existing = await this.client.readSession(intent.sessionId);
        if (!existing || existing.id !== intent.sessionId)
          throw new ServiceUnavailableException();
        checkSessionIdentity(existing, intent.id, live);
        existingUrl = payableUrl(existing);
      }
      if (intent.offerUnitAmount === null || intent.offerCurrency === null)
        throw new ServiceUnavailableException();
      validateOffer(
        await this.client.readPrice(intent.offerPrice),
        {
          ...intent,
          offerUnitAmount: intent.offerUnitAmount,
          offerCurrency: intent.offerCurrency,
        },
        live,
      );
      if (existingUrl) return { url: existingUrl };
      const metadata = {
        purchaseIntentId: intent.id,
        ...(intent.attributionId
          ? { attributionId: intent.attributionId }
          : {}),
      };
      const session = await this.client.createSession(
        {
          mode: "payment",
          ...(intent.allowPromotionCodes
            ? { allow_promotion_codes: true }
            : {}),
          line_items: [{ price: intent.offerPrice, quantity: 1 }],
          managed_payments: { enabled: true },
          success_url: intent.siteOrigin + "/checkout/success",
          cancel_url: intent.siteOrigin + "/checkout/cancel",
          metadata,
          payment_intent_data: {
            metadata: { purchaseIntentId: intent.id },
          },
        },
        "carvd-checkout-" + intent.id,
      );
      checkSessionIdentity(session, intent.id, live);
      await this.repo.bindSession(intent.id, session.id);
      return { url: payableUrl(session) };
    } catch (e) {
      if (e instanceof HttpException) throw e;
      throw new ServiceUnavailableException();
    }
  }
  async receive(raw: Buffer | undefined, signature: string | undefined) {
    if (!Buffer.isBuffer(raw) || !raw.length) throw new BadRequestException();
    if (!signature) throw new UnauthorizedException();
    try {
      const event = this.client.verify(raw, signature);
      if (
        event.object !== "event" ||
        event.livemode !== (this.config.deploymentEnvironment === "production")
      )
        throw new BadRequestException();
      const normalized = translate(event);
      if (!normalized) return;
      const eventId = stripeId(event.id);
      if (await this.repo.wasProcessed(eventId)) return;
      const { resource, change } = normalized;
      const session =
        change.kind === "checkout"
          ? await this.client.readSession(resource)
          : await this.client.sessionForPayment(change.payment);
      if (!session) {
        if (
          change.kind !== "checkout" &&
          (await this.client.isCarvdPayment(change.payment))
        )
          throw new ServiceUnavailableException();
        return;
      }
      const id = intentId(session);
      if (!id) return;
      if (
        change.kind === "checkout" &&
        change.expectsPaid &&
        !["paid", "no_payment_required"].includes(session.payment_status)
      )
        throw new ServiceUnavailableException();
      if (
        session.livemode !== event.livemode ||
        (change.kind === "checkout" && resource !== session.id)
      )
        throw new BadRequestException();
      const observed =
        change.kind === "checkout"
          ? change
          : await currentAdjustment(
              this.client,
              change,
              session,
              await this.repo.adjustmentVersion(id),
            );
      await this.repo.apply(
        {
          eventId,
          type: event.type,
          resource,
          sha: digest(raw),
          date: new Date(event.created * 1000),
        },
        session,
        observed,
      );
    } catch (e) {
      if (e instanceof HttpException) throw e;
      throw new ServiceUnavailableException();
    }
  }
}
