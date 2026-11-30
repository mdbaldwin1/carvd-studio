import { randomUUID, createHmac } from "node:crypto";
import { sql } from "drizzle-orm";
import request from "supertest";
import {
  describe,
  it,
  beforeAll,
  beforeEach,
  afterAll,
  expect,
  vi,
} from "vitest";
import {
  integrationContext,
  manifest,
} from "../../test/integration/database-helper";
import { createApp } from "../main";
import { LicenseKeyGenerator } from "../licensing/license-key-generator";
import type Stripe from "stripe";
import { StripeClient } from "../commerce/stripe/stripe.client";

describe.skipIf(!process.env.TEST_DATABASE_URL)("Stripe commerce", () => {
  let ctx: Awaited<ReturnType<typeof integrationContext>>,
    app: Awaited<ReturnType<typeof createApp>>;
  let client: StripeClient;
  let session: Stripe.Checkout.Session;
  const key = () => randomUUID();
  const secret = "integration-signature-fixture";
  let checkoutRequest: Stripe.Checkout.SessionCreateParams;
  let stripeKey: string;
  const checkout = (id: string, referralToken?: string) =>
    request(app.getHttpServer())
      .post("/v1/checkout/sessions")
      .set("Idempotency-Key", id)
      .send({ offering: "desktop-v1-perpetual", referralToken });
  const deliver = (
    type: string,
    object: unknown,
    id = "evt_" + key(),
    created?: number,
  ) => {
    const t = Math.floor(Date.now() / 1000);
    const raw = JSON.stringify({
      id,
      object: "event",
      type,
      livemode: false,
      created: created ?? t,
      data: { object },
    });
    const sig = createHmac("sha256", secret)
      .update(t + "." + raw)
      .digest("hex");
    return request(app.getHttpServer())
      .post("/v1/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", `t=${t},v1=${sig}`)
      .send(raw);
  };
  const completed = () =>
    deliver("checkout.session.completed", { id: session.id });
  const refund = (amount: number) =>
    deliver("charge.refunded", {
      id: "ch_test",
      payment_intent: "pi_test",
      amount: 12000,
      amount_refunded: amount,
      currency: "usd",
    });
  const dispute = (end?: string) =>
    deliver(end ? "charge.dispute.closed" : "charge.dispute.created", {
      id: "dp_test",
      charge: "ch_test",
      payment_intent: "pi_test",
      status: end ?? "needs_response",
    });
  const states = async () =>
    (
      await ctx.db.execute(
        sql`select p.status as purchase,e.status as grant,l.status as license,i.refunded_amount as refund from purchases p join stripe_purchase_intents i on i.purchase_id=p.id join entitlements e on e.source_id=p.id join licenses l on l.entitlement_id=e.id`,
      )
    ).rows;
  beforeAll(async () => {
    ctx = await integrationContext();
    vi.stubEnv("DATABASE_URL", ctx.databaseUrl);
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
    vi.stubEnv("CARVD_DEPLOYMENT_ENV", "test");
    vi.stubEnv("STRIPE_DESKTOP_PRICE_ID", "price_mapped");
    vi.stubEnv("STRIPE_DESKTOP_PRODUCT_ID", "prod_mapped");
    vi.stubEnv("STRIPE_CHECKOUT_SITE_ORIGIN", "https://example.invalid");
    app = await createApp();
    await app.init();
    client = app.get(StripeClient);
  });
  beforeEach(async () => {
    await ctx.reset();
    await ctx.db.execute(
      sql`truncate stripe_purchase_intents,stripe_checkout_limits cascade`,
    );
    session = {
      id: "cs_test_fixture",
      livemode: false,
      mode: "payment",
      status: "complete",
      payment_status: "paid",
      customer: "cus_test",
      customer_details: { email: "Buyer@Example.invalid" },
      currency: "usd",
      amount_total: 12000,
      payment_intent: {
        id: "pi_test",
        status: "succeeded",
        amount_received: 12000,
        currency: "usd",
        latest_charge: "ch_test",
      },
      line_items: {
        has_more: false,
        data: [
          {
            quantity: 1,
            amount_subtotal: 11000,
            amount_discount: 1000,
            amount_tax: 2000,
            amount_total: 12000,
            currency: "usd",
            price: {
              id: "price_mapped",
              product: "prod_mapped",
              type: "one_time",
            },
          },
        ],
      },
      url: "https://checkout.stripe.com/c/pay/test",
      created: 1700000000,
    } as unknown as Stripe.Checkout.Session;
    vi.spyOn(client, "createSession").mockImplementation(async (p, k) => {
      checkoutRequest = p;
      stripeKey = k;
      session.metadata = p.metadata as Stripe.Metadata;
      return session;
    });
    vi.spyOn(client, "readSession").mockImplementation(async () => session);
    vi.spyOn(client, "sessionForPayment").mockImplementation(
      async () => session,
    );
  });
  afterAll(async () => {
    await app?.close();
    await ctx?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  it("maps exactly one server-owned item, snapshots idempotent attribution and prevents divergent replay", async () => {
    const id = key(),
      token = "opaque-referral-fixture";
    const first = await checkout(id, token).expect(201);
    expect(first.body).toEqual({ url: session.url });
    expect((await checkout(id, token).expect(201)).body).toEqual(first.body);
    expect(checkoutRequest.line_items).toEqual([
      { price: "price_mapped", quantity: 1 },
    ]);
    expect(checkoutRequest.mode).toBe("payment");
    expect(checkoutRequest.metadata).toEqual({
      purchaseIntentId: expect.stringMatching(/^[a-f0-9-]{36}$/),
    });
    expect(JSON.stringify(checkoutRequest)).not.toContain(token);
    expect(stripeKey).not.toBe(id);
    await checkout(id, "other-token").expect(409);
    const rows = (
      await ctx.db.execute(sql`select * from stripe_purchase_intents`)
    ).rows;
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(token);
  });
  it("fulfills a paid mapped item once across event IDs and shares eligible legacy customers", async () => {
    await ctx.commerce.applyLegacyManifest(manifest(), "apply");
    await checkout(key()).expect(201);
    await Promise.all(
      [1, 2].map(() =>
        deliver(
          "checkout.session.completed",
          { id: session.id },
          "evt_same",
        ).expect(200),
      ),
    );
    await completed().expect(200);
    expect(await states()).toEqual([
      { purchase: "paid", grant: "active", license: "active", refund: 0 },
    ]);
    const rows = await ctx.db.execute(
      sql`select (select count(*)::int from customers) as customers,(select count(*)::int from license_secrets) as secrets,(select count(*)::int from provider_events where provider='stripe') as events,(select count(*)::int from admin_audit_events a join licenses l on a.result_id=l.id where l.source='stripe') as audited`,
    );
    expect(rows.rows[0]).toEqual({
      customers: 1,
      secrets: 2,
      events: 2,
      audited: 1,
    });
  });
  it("defers unpaid asynchronous Checkout and records failure without issuing a license", async () => {
    await checkout(key()).expect(201);
    session.payment_status = "unpaid";
    await completed().expect(200);
    await deliver("checkout.session.async_payment_failed", {
      id: session.id,
    }).expect(200);
    expect(await states()).toEqual([]);
    expect(
      (await ctx.db.execute(sql`select status from stripe_purchase_intents`))
        .rows[0],
    ).toEqual({ status: "failed" });
    session.payment_status = "paid";
    await deliver("checkout.session.async_payment_succeeded", {
      id: session.id,
    }).expect(200);
    await deliver("checkout.session.async_payment_failed", {
      id: session.id,
    }).expect(200);
    expect(await states()).toEqual([
      { purchase: "paid", grant: "active", license: "active", refund: 0 },
    ]);
  });
  it("persists early and increasing refunds without regressing a full refund", async () => {
    await checkout(key()).expect(201);
    await refund(1200).expect(200);
    await completed().expect(200);
    expect(await states()).toEqual([
      { purchase: "paid", grant: "active", license: "active", refund: 1200 },
    ]);
    await refund(12000).expect(200);
    await refund(1200).expect(200);
    await completed().expect(200);
    expect(await states()).toEqual([
      {
        purchase: "refunded",
        grant: "revoked",
        license: "revoked",
        refund: 12000,
      },
    ]);
  });
  it("suspends disputed access, restores won disputes and ignores a stale opening", async () => {
    await checkout(key()).expect(201);
    await dispute().expect(200);
    await completed().expect(200);
    expect(await states()).toEqual([
      {
        purchase: "disputed",
        grant: "suspended",
        license: "disabled",
        refund: 0,
      },
    ]);
    await dispute("won").expect(200);
    await dispute().expect(200);
    expect(await states()).toEqual([
      { purchase: "paid", grant: "active", license: "active", refund: 0 },
    ]);
  });
  it("keeps an administrative revocation through dispute recovery", async () => {
    await checkout(key()).expect(201);
    await completed().expect(200);
    await dispute().expect(200);
    await ctx.db.execute(
      sql`update licenses set admin_revoked_at=now(),status='revoked'`,
    );
    await dispute("won").expect(200);
    expect(await states()).toEqual([
      { purchase: "paid", grant: "active", license: "revoked", refund: 0 },
    ]);
  });
  it("declines wrong line items and rolls back receipt, customer and license together on issuance failure", async () => {
    await checkout(key()).expect(201);
    const line = session.line_items!.data[0]!;
    line.quantity = 2;
    await completed().expect(400);
    line.quantity = 1;
    const generator = vi
      .spyOn(app.get(LicenseKeyGenerator), "generate")
      .mockImplementationOnce(() => {
        throw new Error("private provider details");
      });
    const response = await completed().expect(503);
    generator.mockRestore();
    expect(JSON.stringify(response.body)).not.toContain("private");
    expect(
      (
        await ctx.db.execute(
          sql`select (select count(*)::int from provider_events) as events,(select count(*)::int from customers) as customers`,
        )
      ).rows[0],
    ).toEqual({ events: 0, customers: 0 });
    await completed().expect(200);
  });
  it("requires a successful event before issuance even if an earlier failure is delivered late", async () => {
    await checkout(key()).expect(201);
    await deliver("checkout.session.async_payment_failed", {
      id: session.id,
    }).expect(200);
    expect(await states()).toEqual([]);
    await deliver("checkout.session.async_payment_succeeded", {
      id: session.id,
    }).expect(200);
    expect(await states()).toHaveLength(1);
  });
  it("retains full refund and lost dispute restrictions when success or an old dispute arrives later", async () => {
    await checkout(key()).expect(201);
    await dispute("lost").expect(200);
    await completed().expect(200);
    expect(await states()).toEqual([
      { purchase: "disputed", grant: "revoked", license: "revoked", refund: 0 },
    ]);
    await refund(12000).expect(200);
    await dispute().expect(200);
    expect(await states()).toEqual([
      {
        purchase: "refunded",
        grant: "revoked",
        license: "revoked",
        refund: 12000,
      },
    ]);
  });
  it("blocks further session attempts from the same address until the database window expires", async () => {
    const id = key();
    await checkout(id).expect(201);
    await ctx.db.execute(sql`update stripe_checkout_limits set attempts=20`);
    await checkout(id).expect(429);
    await ctx.db.execute(
      sql`update stripe_checkout_limits set window_start=now()-interval '2 minutes'`,
    );
    await checkout(id).expect(201);
  });
  it("retries ambiguous provider failures with the original intent, price and idempotency key", async () => {
    const id = key(),
      keys: string[] = [];
    const create = vi.mocked(client.createSession);
    create.mockImplementationOnce(async (_params, k) => {
      keys.push(k);
      throw new Error("sensitive provider response");
    });
    const failed = await checkout(id).expect(503);
    expect(JSON.stringify(failed.body)).not.toContain("sensitive");
    vi.stubEnv("STRIPE_DESKTOP_PRICE_ID", "price_rotated");
    try {
      await checkout(id).expect(201);
      expect(keys).toEqual([stripeKey]);
      expect(checkoutRequest.line_items).toEqual([
        { price: "price_mapped", quantity: 1 },
      ]);
    } finally {
      vi.stubEnv("STRIPE_DESKTOP_PRICE_ID", "price_mapped");
    }
  });
  it("retries async success when Stripe's Session read has not yet observed settlement", async () => {
    await checkout(key()).expect(201);
    session.payment_status = "unpaid";
    const success = () =>
      deliver(
        "checkout.session.async_payment_succeeded",
        { id: session.id },
        "evt_lagged",
      );
    await success().expect(503);
    session.payment_status = "paid";
    await success().expect(200);
    expect(await states()).toEqual([
      { purchase: "paid", grant: "active", license: "active", refund: 0 },
    ]);
  });
  it("retries an early Carvd payment adjustment while Stripe's session lookup is empty", async () => {
    await checkout(key()).expect(201);
    expect(checkoutRequest.payment_intent_data?.metadata).toEqual({
      purchaseIntentId: session.metadata!.purchaseIntentId,
    });
    vi.mocked(client.sessionForPayment).mockResolvedValueOnce(undefined);
    vi.spyOn(client, "isCarvdPayment").mockResolvedValueOnce(true);
    await refund(12000).expect(503);
    await refund(12000).expect(200);
    await completed().expect(200);
    expect(await states()).toEqual([
      {
        purchase: "refunded",
        grant: "revoked",
        license: "revoked",
        refund: 12000,
      },
    ]);
  });
  it("retains the full refund's effective date when the original payment arrives later", async () => {
    await checkout(key()).expect(201);
    await deliver(
      "charge.refunded",
      {
        id: "ch_test",
        payment_intent: "pi_test",
        amount: 12000,
        amount_refunded: 12000,
        currency: "usd",
      },
      "evt_refund_date",
      1700001200,
    ).expect(200);
    await deliver(
      "checkout.session.completed",
      { id: session.id },
      "evt_paid_date",
      1700000000,
    ).expect(200);
    const rows = await ctx.db.execute(
      sql`select extract(epoch from refunded_at)::int as refunded,extract(epoch from purchased_at)::int as paid from purchases`,
    );
    expect(rows.rows).toEqual([{ paid: 1700000000, refunded: 1700001200 }]);
  });
  it("separates hosted checkout rate windows using the platform-assigned address", async () => {
    vi.stubEnv("VERCEL", "1");
    const id = key();
    try {
      await checkout(id).set("x-vercel-forwarded-for", "192.0.2.1").expect(201);
      await ctx.db.execute(sql`update stripe_checkout_limits set attempts=20`);
      await checkout(id).set("x-vercel-forwarded-for", "192.0.2.2").expect(201);
    } finally {
      vi.stubEnv("VERCEL", undefined);
    }
  });
});
