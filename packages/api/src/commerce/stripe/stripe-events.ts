import { isStripeIdentifier } from "./stripe-identifier";
import type { StripeClient } from "./stripe.client";
import {
  BadRequestException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type Stripe from "stripe";

export function stripeId(value: unknown): string {
  if (!isStripeIdentifier(value)) throw new BadRequestException();
  return value;
}
export const objectId = (obj: string | { id: string } | null) =>
  typeof obj === "string" ? obj : obj?.id;
export function intentId(session: Stripe.Checkout.Session) {
  const id = session.metadata?.purchaseIntentId;
  if (id === undefined) return undefined;
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
    throw new BadRequestException();
  return id;
}
function amount(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > 2147483647
  )
    throw new BadRequestException();
  return value;
}
type CheckoutChange = {
  kind: "checkout";
  failed: boolean;
  expectsPaid: boolean;
};
type Adjustment = { charge: string; payment: string };
export type PaymentNotice =
  | CheckoutChange
  | (Adjustment &
      (
        | { kind: "refund"; refundId?: string; notifiedStatus?: string | null }
        | { kind: "dispute"; dispute: string; notifiedStatus: string }
      ));
export type PaymentChange =
  | CheckoutChange
  | (Adjustment & { version: number } & (
        | {
            kind: "refund";
            refundIds: string[];
            refunded: number;
            currency: string;
            lastRefundAt: Date | null;
          }
        | {
            kind: "dispute";
            dispute: string;
            state: "lost" | "won" | "open" | "warning_closed";
          }
      ));
export function translate(
  event: Stripe.Event,
): { resource: string; change: PaymentNotice } | undefined {
  switch (event.type) {
    case "checkout.session.async_payment_failed":
    case "checkout.session.async_payment_succeeded":
    case "checkout.session.completed":
      return {
        resource: stripeId(event.data.object.id),
        change: {
          kind: "checkout",
          failed: event.type === "checkout.session.async_payment_failed",
          expectsPaid:
            event.type === "checkout.session.async_payment_succeeded" ||
            (event.type === "checkout.session.completed" &&
              ["paid", "no_payment_required"].includes(
                event.data.object.payment_status,
              )),
        },
      };
    case "charge.refunded": {
      const charge = event.data.object;
      if (!charge.payment_intent) return;
      return {
        resource: stripeId(charge.id),
        change: {
          kind: "refund",
          charge: stripeId(charge.id),
          payment: stripeId(objectId(charge.payment_intent)),
        },
      };
    }
    case "refund.created":
    case "refund.failed":
    case "refund.updated":
    case "charge.refund.updated": {
      const refund = event.data.object;
      if (!refund.payment_intent || !refund.charge) return;
      const refundId = stripeId(refund.id);
      return {
        resource: refundId,
        change: {
          kind: "refund",
          refundId,
          notifiedStatus: refund.status,
          charge: stripeId(objectId(refund.charge)),
          payment: stripeId(objectId(refund.payment_intent)),
        },
      };
    }
    case "charge.dispute.created":
    case "charge.dispute.updated":
    case "charge.dispute.closed":
    case "charge.dispute.funds_reinstated":
    case "charge.dispute.funds_withdrawn": {
      const d = event.data.object;
      if (!d.payment_intent) return;
      return {
        resource: stripeId(d.id),
        change: {
          kind: "dispute",
          dispute: stripeId(d.id),
          notifiedStatus: d.status,
          charge: stripeId(objectId(d.charge)),
          payment: stripeId(objectId(d.payment_intent)),
        },
      };
    }
  }
}

export async function currentAdjustment(
  client: StripeClient,
  notice: Exclude<PaymentNotice, CheckoutChange>,
  session: Stripe.Checkout.Session,
  version: number,
): Promise<PaymentChange> {
  if (notice.kind === "dispute") {
    const d = await client.readDispute(notice.dispute);
    if (
      d.object !== "dispute" ||
      d.id !== notice.dispute ||
      d.livemode !== session.livemode ||
      objectId(d.charge) !== notice.charge ||
      objectId(d.payment_intent) !== notice.payment
    )
      throw new BadRequestException();
    const state: string = d.status;
    if (notice.notifiedStatus === "won" && state !== "won")
      throw new ServiceUnavailableException();
    switch (state) {
      case "won":
      case "lost":
      case "warning_closed":
        return { ...notice, state, version };
      case "prevented":
        return { ...notice, state: "warning_closed", version };
      case "needs_response":
      case "under_review":
      case "warning_needs_response":
      case "warning_under_review":
      case "appeal_needs_response":
      case "appeal_under_review":
        if (
          ["lost", "won", "warning_closed", "prevented"].includes(
            notice.notifiedStatus,
          )
        )
          throw new ServiceUnavailableException();
        return { ...notice, state: "open", version };
      default:
        throw new ServiceUnavailableException();
    }
  }
  const ids = new Set<string>();
  let refunded = 0,
    latest = 0;
  for await (const refund of client.listRefunds(notice.charge)) {
    const id = stripeId(refund.id);
    if (
      refund.object !== "refund" ||
      ids.has(id) ||
      objectId(refund.charge) !== notice.charge ||
      objectId(refund.payment_intent) !== notice.payment ||
      refund.currency !== session.currency
    )
      throw new BadRequestException();
    ids.add(id);
    // Failed and canceled are final corrections to an earlier successful refund.
    if (
      id === notice.refundId &&
      (notice.notifiedStatus === "failed" ||
        notice.notifiedStatus === "canceled") &&
      refund.status !== "failed" &&
      refund.status !== "canceled"
    )
      throw new ServiceUnavailableException();
    switch (refund.status) {
      case "succeeded":
        refunded = amount(refunded + amount(refund.amount));
        latest = Math.max(latest, refund.created);
        break;
      case "pending":
      case "requires_action":
        if (id === notice.refundId && notice.notifiedStatus === "succeeded")
          throw new ServiceUnavailableException();
        break;
      case "failed":
      case "canceled":
        break;
      default:
        throw new ServiceUnavailableException();
    }
  }
  if (!ids.size || (notice.refundId && !ids.has(notice.refundId)))
    throw new ServiceUnavailableException();
  return {
    ...notice,
    version,
    refunded,
    refundIds: [...ids].sort(),
    currency: session.currency!,
    lastRefundAt: refunded > 0 ? new Date(latest * 1000) : null,
  };
}

export function validateOffer(
  price: Stripe.Price,
  offer: {
    offerPrice: string;
    offerProduct: string;
    offerUnitAmount: number;
    offerCurrency: string;
  },
  live: boolean,
) {
  const unit = offer.offerUnitAmount;
  const fixedAmount = (value: {
    unit_amount: number | null;
    unit_amount_decimal: Stripe.Price["unit_amount_decimal"];
    custom_unit_amount: unknown;
  }) =>
    value.custom_unit_amount === null &&
    value.unit_amount === unit &&
    (value.unit_amount_decimal === null ||
      String(value.unit_amount_decimal).replace(/\.0+$/, "") === String(unit));
  if (
    price.object !== "price" ||
    price.id !== offer.offerPrice ||
    objectId(price.product) !== offer.offerProduct ||
    price.active !== true ||
    price.livemode !== live ||
    price.type !== "one_time" ||
    price.billing_scheme !== "per_unit" ||
    price.transform_quantity !== null ||
    !Number.isSafeInteger(unit) ||
    unit <= 0 ||
    price.currency !== offer.offerCurrency ||
    !fixedAmount(price) ||
    Object.entries(price.currency_options ?? {}).some(
      ([currency, option]) =>
        currency !== offer.offerCurrency || !fixedAmount(option),
    )
  )
    throw new ServiceUnavailableException();
}
export function paidLine(
  session: Stripe.Checkout.Session,
  price: string,
  product: string,
) {
  const items = session.line_items,
    line = items?.data[0],
    payment = session.payment_intent;
  if (
    session.status !== "complete" ||
    session.mode !== "payment" ||
    !items ||
    items.has_more ||
    items.data.length !== 1 ||
    !line ||
    line.quantity !== 1 ||
    line.price?.id !== price ||
    objectId(line.price.product) !== product ||
    line.price.type !== "one_time" ||
    !session.currency ||
    !/^[a-z]{3}$/.test(session.currency) ||
    line.currency !== session.currency
  )
    throw new BadRequestException();
  const total = amount(session.amount_total);
  if (total !== amount(line.amount_total)) throw new BadRequestException();
  if (total === 0) {
    // A fully discounted one-time Checkout completes without creating a PaymentIntent.
    const subtotal = amount(line.amount_subtotal);
    if (
      payment !== null ||
      !["paid", "no_payment_required"].includes(session.payment_status) ||
      subtotal === 0 ||
      amount(session.amount_subtotal) !== subtotal ||
      amount(line.amount_discount) !== subtotal ||
      amount(line.amount_tax) !== 0 ||
      !session.discounts?.length
    )
      throw new BadRequestException();
  } else if (
    session.payment_status !== "paid" ||
    !payment ||
    typeof payment === "string" ||
    payment.currency !== session.currency ||
    payment.status !== "succeeded" ||
    amount(payment.amount_received) !== total
  )
    throw new BadRequestException();
  // The settled line total includes tax (including inclusive taxes) and discounts.
  const net = amount(total - amount(line.amount_tax));
  const email = session.customer_details?.email;
  if (
    typeof email !== "string" ||
    email.length > 320 ||
    !/^[^\s@]+@[^\s@]+$/.test(email)
  )
    throw new BadRequestException();
  return {
    total,
    net,
    currency: session.currency,
    email,
    customerId: session.customer ? stripeId(objectId(session.customer)) : null,
  };
}
