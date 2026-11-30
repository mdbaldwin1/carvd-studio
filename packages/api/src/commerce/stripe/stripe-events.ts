import { BadRequestException } from "@nestjs/common";
import type Stripe from "stripe";

export function stripeId(value: unknown, prefix: string): string {
  if (
    typeof value !== "string" ||
    value.length > 255 ||
    !value.startsWith(prefix + "_") ||
    !/^[a-z0-9_-]+$/i.test(value)
  )
    throw new BadRequestException();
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
export type PaymentChange =
  | { kind: "checkout"; failed: boolean; expectsPaid: boolean }
  | {
      kind: "refund";
      charge: string;
      payment: string;
      total: number;
      refunded: number;
      currency: string;
    }
  | {
      kind: "dispute";
      charge: string;
      payment: string;
      dispute: string;
      state: "won" | "lost" | "open" | "warning_closed";
    };
export function translate(
  event: Stripe.Event,
): { resource: string; change: PaymentChange } | undefined {
  switch (event.type) {
    case "checkout.session.async_payment_failed":
    case "checkout.session.async_payment_succeeded":
    case "checkout.session.completed":
      return {
        resource: stripeId(event.data.object.id, "cs"),
        change: {
          kind: "checkout",
          expectsPaid:
            event.type === "checkout.session.async_payment_succeeded" ||
            (event.type === "checkout.session.completed" &&
              event.data.object.payment_status === "paid"),
          failed: event.type === "checkout.session.async_payment_failed",
        },
      };
    case "charge.refunded": {
      const c = event.data.object,
        charge = stripeId(c.id, "ch");
      if (!c.payment_intent) return;
      return {
        resource: charge,
        change: {
          kind: "refund",
          charge,
          payment: stripeId(objectId(c.payment_intent), "pi"),
          total: amount(c.amount),
          refunded: amount(c.amount_refunded),
          currency: c.currency,
        },
      };
    }
    case "charge.dispute.created":
    case "charge.dispute.updated":
    case "charge.dispute.closed": {
      const d = event.data.object,
        dispute = stripeId(d.id, "dp");
      if (!d.payment_intent) return;
      const state: string = d.status;
      if (
        event.type === "charge.dispute.closed" &&
        state !== "won" &&
        state !== "lost" &&
        state !== "warning_closed"
      )
        throw new BadRequestException();
      return {
        resource: dispute,
        change: {
          kind: "dispute",
          dispute,
          charge: stripeId(objectId(d.charge), "ch"),
          payment: stripeId(objectId(d.payment_intent), "pi"),
          state:
            event.type === "charge.dispute.closed" &&
            (state === "won" || state === "lost" || state === "warning_closed")
              ? state
              : "open",
        },
      };
    }
  }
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
    line.currency !== session.currency ||
    !payment ||
    typeof payment === "string" ||
    payment.currency !== session.currency ||
    payment.status !== "succeeded"
  )
    throw new BadRequestException();
  const total = amount(session.amount_total);
  if (
    total === 0 ||
    total !== amount(payment.amount_received) ||
    total !== amount(line.amount_total)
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
    customerId: session.customer
      ? stripeId(objectId(session.customer), "cus")
      : null,
  };
}
