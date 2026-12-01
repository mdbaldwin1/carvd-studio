import { AdminRepository } from "./admin.repository";
import { SupportQueries } from "../admin/support-queries";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID, createHmac, createHash } from "node:crypto";
import { AffiliateRepository } from "./affiliate.repository";
import { authUsers, stripePurchaseIntents } from "./schema";
import { CheckoutAttribution } from "./stripe.repository";
import { Logger } from "@nestjs/common";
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
import { RecoveryRepository, customerEmailHmac } from "./recovery.repository";
import { StripeClient } from "../commerce/stripe/stripe.client";

const smtp = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => smtp } }));
describe.skipIf(!process.env.TEST_DATABASE_URL)("Stripe commerce", () => {
  let ctx: Awaited<ReturnType<typeof integrationContext>>,
    app: Awaited<ReturnType<typeof createApp>>;
  let client: StripeClient;
  let session: Stripe.Checkout.Session;
  const key = () => randomUUID();
  const secret = "integration-signature-fixture";
  let checkoutRequest: Stripe.Checkout.SessionCreateParams;
  let stripeKey: string;
  let price: Stripe.Price,
    currentDispute: Stripe.Dispute,
    refunds: Stripe.Refund[];
  const refundRow = (amount: number, status: string, id = "re_fixture") =>
    ({
      id,
      object: "refund",
      charge: "py_fixture",
      payment_intent: "pi_test",
      currency: "usd",
      amount,
      status,
      created: 1700001200,
    }) as Stripe.Refund;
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
      data: {
        object:
          type === "checkout.session.completed"
            ? { payment_status: session.payment_status, ...(object as object) }
            : object,
      },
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
  const refund = (amount: number) => {
    if (!refunds.length || amount > refunds[0]!.amount)
      refunds = [refundRow(amount, "succeeded")];
    return deliver("charge.refunded", {
      id: "py_fixture",
      payment_intent: "pi_test",
      amount: 12000,
      amount_refunded: amount,
      currency: "usd",
    });
  };
  const dispute = (end?: string) => {
    if (end) currentDispute.status = end;
    return deliver(end ? "charge.dispute.closed" : "charge.dispute.created", {
      id: "du_fixture",
      charge: "py_fixture",
      payment_intent: "pi_test",
      status: end ?? "needs_response",
    });
  };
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
    vi.stubEnv("STRIPE_DESKTOP_UNIT_AMOUNT", "11000");
    vi.stubEnv("STRIPE_DESKTOP_CURRENCY", "usd");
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
    price = {
      object: "price",
      id: "price_mapped",
      product: "prod_mapped",
      active: true,
      livemode: false,
      type: "one_time",
      billing_scheme: "per_unit",
      unit_amount: 11000,
      unit_amount_decimal: "11000",
      currency: "usd",
      custom_unit_amount: null,
      transform_quantity: null,
    } as unknown as Stripe.Price;
    currentDispute = {
      object: "dispute",
      id: "du_fixture",
      charge: "py_fixture",
      payment_intent: "pi_test",
      livemode: false,
      status: "needs_response",
    } as Stripe.Dispute;
    refunds = [];
    Object.assign(client, {
      readPrice: vi.fn(async () => price),
      readDispute: vi.fn(async () => ({ ...currentDispute })),
      listRefunds: async function* () {
        for (const refund of refunds) yield { ...refund };
      },
    });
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
        latest_charge: "py_fixture",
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
      return {
        ...session,
        status: "open",
        payment_status: "unpaid",
        payment_intent: null,
      };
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
  const cronSecret = "synthetic-cron-bearer-for-integration-tests";
  const runCron = (value = cronSecret) =>
    request(app.getHttpServer())
      .get("/v1/cron/license-delivery")
      .set("Authorization", "Bearer " + value);
  const observe = (id: string) =>
    request(app.getHttpServer())
      .get("/v1/checkout/status")
      .set("Idempotency-Key", id);
  function configureMail() {
    vi.stubEnv("CRON_SECRET", cronSecret);
    vi.stubEnv("AUTH_SMTP_URL", "smtps://test.invalid");
    vi.stubEnv("AUTH_EMAIL_FROM", "delivery@example.invalid");
    smtp.sendMail
      .mockReset()
      .mockResolvedValue({ accepted: ["Buyer@Example.invalid"] });
  }
  it("observes only this attempt and atomically queues one message independent of SMTP", async () => {
    configureMail();
    const attempt = key();
    await checkout(attempt).expect(201);
    expect((await observe(attempt).expect(200)).body).toEqual({
      status: "pending",
    });
    expect(await states()).toEqual([]);
    await completed().expect(200);
    await completed().expect(200);
    expect((await observe(attempt).expect(200)).body).toEqual({
      status: "fulfilled",
    });
    await observe(key()).expect(404);
    expect(smtp.sendMail).not.toHaveBeenCalled();
    const rows = (await ctx.db.execute(sql`select * from delivery_outbox`))
      .rows;
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toMatch(/buyer@|CARVD1-/i);
    await runCron("wrong").expect(401);
    expect((await runCron().expect(200)).body).toMatchObject({
      claimed: 1,
      sent: 1,
    });
    expect(smtp.sendMail.mock.calls[0]?.[0]).toMatchObject({
      text: expect.stringMatching(/CARVD1-/i),
    });
    expect((await runCron().expect(200)).body.claimed).toBe(0);
  });
  it.each(["dispute", "refund"] as const)(
    "holds the original unsent job through a reversible %s without spending attempts",
    async (restriction) => {
      configureMail();
      await checkout(key()).expect(201);
      if (restriction === "dispute") await dispute().expect(200);
      else await refund(12000).expect(200);
      await completed().expect(200);
      const jobs = async () =>
        (
          await ctx.db.execute(
            sql`select id,status,attempts from delivery_outbox`,
          )
        ).rows;
      const [original] = await jobs();
      for (let run = 0; run < 2; run++)
        expect((await runCron().expect(200)).body.claimed).toBe(0);
      expect(await jobs()).toEqual([original]);
      expect(smtp.sendMail).not.toHaveBeenCalled();
      if (restriction === "dispute") await dispute("won").expect(200);
      else {
        refunds[0]!.status = "failed";
        await deliver("refund.failed", refunds[0]!).expect(200);
      }
      expect((await runCron().expect(200)).body.sent).toBe(1);
      // A second restriction/recovery must leave the original successful delivery alone.
      currentDispute.status = "needs_response";
      await dispute().expect(200);
      await dispute("won").expect(200);
      await completed().expect(200);
      expect((await runCron().expect(200)).body.claimed).toBe(0);
      expect(await jobs()).toEqual([
        { id: original!.id, status: "sent", attempts: 1 },
      ]);
      expect(smtp.sendMail).toHaveBeenCalledTimes(1);
    },
  );
  it("keeps the unsent final attempt when a Stripe restriction arrives after a claim", async () => {
    configureMail();
    await checkout(key()).expect(201);
    await completed().expect(200);
    await ctx.db.execute(sql`update delivery_outbox set attempts=7`);
    // Commit the restriction in the claim transaction, before the worker reads its envelopes.
    await ctx.db
      .execute(sql`create function fixture_dispute_at_claim() returns trigger language plpgsql as $$
      begin
        update licenses set status='disabled' where id=new.license_id;
        update entitlements set status='suspended' where id=(select entitlement_id from licenses where id=new.license_id);
        return new;
      end $$`);
    try {
      await ctx.db
        .execute(sql`create trigger fixture_dispute after update on delivery_outbox
        for each row when (new.status='leased') execute function fixture_dispute_at_claim()`);
      await runCron().expect(200);
      expect(smtp.sendMail).not.toHaveBeenCalled();
      expect(
        (
          await ctx.db.execute(
            sql`select status,attempts,lease_id from delivery_outbox`,
          )
        ).rows,
      ).toEqual([{ status: "pending", attempts: 7, lease_id: null }]);
    } finally {
      await ctx.db.execute(
        sql`drop function fixture_dispute_at_claim() cascade`,
      );
    }
    await completed().expect(200);
    expect((await runCron().expect(200)).body.sent).toBe(1);
  });
  it("rehearses the two restore gaps before releasing signed Stripe redeliveries", async () => {
    configureMail();
    await checkout(key()).expect(201);
    const [beforeFulfillment] = await ctx.db
      .select()
      .from(stripePurchaseIntents);
    const eventId = "evt_" + key();
    const redeliver = () =>
      deliver("checkout.session.completed", { id: session.id }, eventId);
    await redeliver().expect(200);
    await runCron().expect(200);
    expect(smtp.sendMail).toHaveBeenCalledTimes(1);
    const original = (
      await ctx.db.execute<{ id: string; key_hmac: string }>(
        sql`select id,key_hmac from licenses`,
      )
    ).rows[0]!;
    // Restore a synthetic database image from before the intent. The provider still has the session.
    await ctx.reset();
    await redeliver().expect(503);
    expect(
      (
        await ctx.db.execute(
          sql`select id from provider_events where provider='stripe'`,
        )
      ).rowCount,
    ).toBe(0);
    // Recreate the exact saved pre-fulfillment intent. The same signed receipt can issue again.
    await ctx.db.insert(stripePurchaseIntents).values(beforeFulfillment!);
    await redeliver().expect(200);
    const replacement = (
      await ctx.db.execute<{ id: string; key_hmac: string }>(
        sql`select id,key_hmac from licenses`,
      )
    ).rows[0]!;
    expect(replacement.id === original.id).toBe(false);
    expect(replacement.key_hmac === original.key_hmac).toBe(false);
    expect(
      (await ctx.db.execute(sql`select status from delivery_outbox`)).rows,
    ).toEqual([{ status: "pending" }]);
    expect(smtp.sendMail).toHaveBeenCalledTimes(1);
  });
  it("rolls back the paid grant and receipt if enqueue fails", async () => {
    await checkout(key()).expect(201);
    await ctx.db.execute(
      sql`alter table delivery_outbox add constraint fixture_fail_queue check(false) not valid`,
    );
    try {
      await completed().expect(503);
      expect(await states()).toEqual([]);
      expect(
        (await ctx.db.execute(sql`select id from provider_events`)).rows,
      ).toEqual([]);
    } finally {
      await ctx.db.execute(
        sql`alter table delivery_outbox drop constraint fixture_fail_queue`,
      );
    }
    await completed().expect(200);
  });
  it("backs off transient failures, redacts provider errors and permanently fails rejected recipients", async () => {
    configureMail();
    await checkout(key()).expect(201);
    await completed().expect(200);
    smtp.sendMail.mockRejectedValueOnce(
      new Error("private recipient Buyer@Example.invalid"),
    );
    expect((await runCron().expect(200)).body).toMatchObject({ retry: 1 });
    expect((await runCron().expect(200)).body.claimed).toBe(0);
    await ctx.db.execute(sql`update delivery_outbox set available_at=now()`);
    smtp.sendMail.mockRejectedValueOnce(
      Object.assign(new Error("private recipient"), {
        responseCode: 550,
        command: "RCPT TO",
      }),
    );
    expect((await runCron().expect(200)).body).toMatchObject({ failed: 1 });
    expect((await runCron().expect(200)).body.claimed).toBe(0);
    await dispute().expect(200);
    await dispute("won").expect(200);
    expect((await runCron().expect(200)).body.claimed).toBe(0);
    expect(smtp.sendMail).toHaveBeenCalledTimes(2);
    const rows = (await ctx.db.execute(sql`select * from delivery_outbox`))
      .rows;
    expect(JSON.stringify(rows)).not.toMatch(
      /private recipient|buyer@|CARVD1-/i,
    );
  });
  it("never delivers a queued license to a changed email during recovery reads", async () => {
    configureMail();
    await checkout(key()).expect(201);
    await completed().expect(200);
    const recovery = app.get(RecoveryRepository);
    const original = recovery.prepareReveal.bind(recovery);
    const spy = vi
      .spyOn(recovery, "prepareReveal")
      .mockImplementationOnce(async (tx, kind, id) => {
        const address = "changed@example.invalid";
        await ctx.db.transaction(async (other) => {
          await other.execute(
            sql`update customers set email_hash=${customerEmailHmac(address, process.env.LICENSE_KEY_HMAC_PEPPER!)} where id=${id}`,
          );
          await recovery.store(other, "customer", id, address);
        });
        return original(tx, kind, id);
      });
    try {
      await runCron().expect(200);
      expect(smtp.sendMail.mock.calls.map((c) => c[0].to)).not.toContain(
        "changed@example.invalid",
      );
    } finally {
      spy.mockRestore();
    }
  });
  it("bounds concurrent claims and fences an expired worker", async () => {
    configureMail();
    await checkout(key()).expect(201);
    await completed().expect(200);
    await ctx.db.execute(
      sql`insert into delivery_outbox(license_id,recipient_hash) select license_id,recipient_hash from delivery_outbox cross join generate_series(1,5)`,
    );
    let unblock!: () => void, entered!: () => void;
    const waiting = new Promise<void>((r) => (unblock = r)),
      sending = new Promise<void>((r) => (entered = r));
    smtp.sendMail.mockImplementationOnce(async () => {
      entered();
      await waiting;
      throw Error("old worker");
    });
    const first = runCron().then((r) => r.body);
    try {
      await sending;
      expect((await runCron().expect(200)).body).toMatchObject({
        claimed: 1,
        sent: 1,
      });
      await vi.waitFor(async () => {
        const [counts] = (
          await ctx.db.execute<{ leased: number; sent: number }>(sql`select
            count(*) filter (where status='leased')::int as leased,
            count(*) filter (where status='sent')::int as sent
          from delivery_outbox`)
        ).rows;
        expect(counts).toEqual({ leased: 1, sent: 5 });
      });
      await ctx.db.execute(
        sql`update delivery_outbox set available_at=now() where status='leased'`,
      );
      expect((await runCron().expect(200)).body.sent).toBe(1);
    } finally {
      unblock();
      await first;
    }
    expect(
      (
        await ctx.db.execute(
          sql`select count(*)::int as n from delivery_outbox where status='sent'`,
        )
      ).rows[0]?.n,
    ).toBe(6);
  });
  it("refuses missing or malformed cron configuration before a claim", async () => {
    for (const value of ["", "tiny", "x".repeat(32) + " "]) {
      vi.stubEnv("CRON_SECRET", value);
      await runCron().expect(503);
    }
  });
  it("takes opaque attribution from the first-party cookie without forwarding it to Stripe", async () => {
    const attempt = key();
    await checkout(attempt)
      .set("Cookie", "carvd_referral=opaqueCookieValue")
      .expect(201);
    expect(JSON.stringify(checkoutRequest)).not.toContain("opaqueCookieValue");
    session.status = "open";
    session.payment_status = "unpaid";
    await checkout(attempt, "opaqueCookieValue").expect(201);
    await checkout(attempt, "different")
      .set("Cookie", "carvd_referral=opaqueCookieValue")
      .expect(400);
  });
  it.each(["complete", "expired"] as const)(
    "distinguishes %s sessions before a second checkout can charge",
    async (status) => {
      const attempt = key();
      await checkout(attempt).expect(201);
      session.status = status;
      session.url = null;
      session.payment_status = "unpaid";
      session.payment_intent = null;
      await ctx.db.execute(
        sql`update stripe_purchase_intents set created_at=now()-interval '25 hours'`,
      );
      const result = await checkout(attempt).expect(409);
      expect(result.headers["carvd-checkout-action"]).toBe(
        status === "expired" ? "restart" : "observe",
      );
      expect((await observe(attempt)).body).toEqual({ status: "pending" });
      expect(
        (await ctx.db.execute(sql`select id from stripe_purchase_intents`))
          .rows,
      ).toHaveLength(1);
    },
  );
  it("keeps an ambiguous expired session under observation if a payment can still settle", async () => {
    const attempt = key();
    await checkout(attempt).expect(201);
    session.url = null;
    session.status = "expired";
    session.payment_status = "unpaid";
    expect(
      (await checkout(attempt).expect(409)).headers["carvd-checkout-action"],
    ).toBe("observe");
  });
  it.each([
    "carvd_referral=invalid@private",
    "carvd_referral=first-private; carvd_referral=second-private",
  ])(
    "ignores an unusable ambient referral without logging its contents",
    async (cookie) => {
      const log = vi
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      const attempt = key();
      try {
        await checkout(attempt).set("Cookie", cookie).expect(201);
        session.status = "open";
        session.payment_status = "unpaid";
        await checkout(attempt).expect(201);
        expect(log.mock.calls).toEqual([
          ["Checkout ignored an unusable referral cookie."],
        ]);
        expect(JSON.stringify(checkoutRequest)).not.toContain("private");
      } finally {
        log.mockRestore();
      }
    },
  );
  it("resumes the original server-side attribution after an ambient cookie becomes malformed", async () => {
    const attempt = key();
    await checkout(attempt)
      .set("Cookie", "carvd_referral=original")
      .expect(201);
    session.status = "open";
    session.payment_status = "unpaid";
    const createCount = vi.mocked(client.createSession).mock.calls.length;
    await checkout(attempt)
      .set("Cookie", "carvd_referral=invalid@cookie")
      .expect(201);
    expect(vi.mocked(client.createSession).mock.calls).toHaveLength(
      createCount,
    );
    await checkout(attempt, "original").expect(201);
    await checkout(attempt, "different")
      .set("Cookie", "carvd_referral=invalid@cookie")
      .expect(409);
  });
  it("resumes the same payable session and original attribution after the referral cookie expires", async () => {
    const attempt = key(),
      attribution = key();
    const resolve = vi
      .spyOn(app.get(CheckoutAttribution), "resolve")
      .mockResolvedValue(attribution);
    const snapshot = async () =>
      (
        await ctx.db.execute(
          sql`select id,session_id,attribution_id,request_hash from stripe_purchase_intents`,
        )
      ).rows;
    const initialCreates = vi.mocked(client.createSession).mock.calls.length;
    try {
      const opened = await checkout(attempt)
        .set("Cookie", "carvd_referral=original")
        .expect(201);
      const original = await snapshot();
      expect(original).toEqual([
        expect.objectContaining({
          session_id: session.id,
          attribution_id: attribution,
        }),
      ]);
      expect(checkoutRequest.metadata?.attributionId).toBe(attribution);
      session.status = "open";
      session.payment_status = "unpaid";
      expect((await checkout(attempt).expect(201)).body).toEqual(opened.body);
      await checkout(attempt, "different").expect(409);
      await checkout(attempt, "different")
        .set("Cookie", "carvd_referral=original")
        .expect(400);
      expect(await snapshot()).toEqual(original);
      expect(vi.mocked(client.createSession)).toHaveBeenCalledTimes(
        initialCreates + 1,
      );
      expect(resolve).toHaveBeenCalledTimes(1);
    } finally {
      resolve.mockRestore();
    }
  });
  it.each(["ring", "pepper"])(
    "preserves all delivery attempts during a global recovery %s outage",
    async (kind) => {
      configureMail();
      await checkout(key()).expect(201);
      await completed().expect(200);
      const configKeys =
        kind === "ring"
          ? ["FIELD_ENCRYPTION_ACTIVE_VERSION", "FIELD_ENCRYPTION_KEY_RING"]
          : ["LICENSE_KEY_HMAC_PEPPER"];
      const saved = configKeys.map((name) => process.env[name]);
      for (const name of configKeys) delete process.env[name];
      const unavailable = await createApp();
      try {
        await unavailable.init();
        await request(unavailable.getHttpServer())
          .get("/v1/cron/license-delivery")
          .set("Authorization", "Bearer " + cronSecret)
          .expect(503);
        expect(
          (
            await ctx.db.execute(
              sql`select attempts,status,lease_id from delivery_outbox`,
            )
          ).rows,
        ).toEqual([{ attempts: 0, status: "pending", lease_id: null }]);
        expect(smtp.sendMail).not.toHaveBeenCalled();
      } finally {
        await unavailable.close();
        configKeys.forEach((name, i) => {
          process.env[name] = saved[i]!;
        });
      }
      expect((await runCron().expect(200)).body.sent).toBe(1);
    },
  );
  async function enrollReferral() {
    const repo = app.get(AffiliateRepository),
      id = key(),
      member = key(),
      email = key() + "@example.invalid";
    await ctx.db
      .insert(authUsers)
      .values({ id: member, email, name: "Affiliate", emailVerified: true });
    await ctx.db.transaction((tx) =>
      repo.invite(tx, { invitationId: id, email }),
    );
    await repo.claim(
      member,
      id,
      "1",
      (await repo.invitations(member)).invitation!.claimToken,
    );
    const token = (await repo.exchange(
      (await repo.program(member)).referralCode!,
      "fixture",
    ))!;
    return {
      repo,
      id,
      member,
      email,
      token,
      command: (
        action: import("../admin/audit.service").AffiliateAction,
        data: Record<string, string>,
        k = key(),
      ) =>
        repo.command(
          { actorId: member, requestId: key(), idempotencyKey: k },
          id,
          action,
          data,
        ),
    };
  }
  it("durably retries a failed commission separately from purchase and license delivery with private source evidence", async () => {
    const { repo, id, member, token } = await enrollReferral();
    await checkout(key(), token).expect(201);
    await nextSecond();
    const settledAt = Math.floor(Date.now() / 1000);
    await nextSecond();
    const failure = vi
      .spyOn(repo, "reconcile")
      .mockImplementation(async (tx) => {
        await tx.execute(sql`select 1 / 0`);
      });
    try {
      await deliver(
        "checkout.session.completed",
        { id: session.id },
        "evt_lagging_affiliate",
        settledAt,
      ).expect(200);
      await deliver(
        "checkout.session.completed",
        { id: session.id },
        "evt_lagging_affiliate",
      ).expect(200);
      await refund(6000).expect(200);
      expect(failure).toHaveBeenCalled();
      expect(
        (
          await ctx.db.execute(
            sql`select (select count(*) from purchases)::int as purchases,(select count(*) from licenses)::int as licenses,(select count(*) from delivery_outbox)::int as mail,(select count(*) from provider_events)::int as events,(select count(*) from affiliate_entries)::int as entries`,
          )
        ).rows[0],
      ).toEqual({ purchases: 1, licenses: 1, mail: 1, events: 2, entries: 0 });
      configureMail();
      await runCron().expect(200);
      await runCron().expect(200);
      expect(smtp.sendMail).toHaveBeenCalledTimes(1);
    } finally {
      failure.mockRestore();
    }
    vi.stubEnv("CRON_SECRET", cronSecret);
    const retry = () =>
      request(app.getHttpServer())
        .get("/v1/cron/affiliate-reconciliation")
        .set("Authorization", "Bearer " + cronSecret);
    await Promise.all([retry().expect(200), retry().expect(200)]);
    await retry().expect(200);
    const audit = await repo.review(id, { limit: 10 });
    expect(audit.ledger).toHaveLength(2);
    const earned = audit.ledger.find((e) => e.kind === "earned")!,
      adjustment = audit.ledger.find((e) => e.kind === "refund_adjustment")!;
    expect(earned).toMatchObject({
      amountMinor: 3000,
      purchaseId: expect.any(String),
      source: {
        category: "sale",
        eventId: "evt_lagging_affiliate",
        resource: session.id,
      },
      attribution: {
        details: {
          tokenId: expect.any(String),
          issuedAt: expect.any(String),
          expiresAt: expect.any(String),
        },
      },
    });
    expect(adjustment).toMatchObject({
      amountMinor: -1500,
      purchaseId: earned.purchaseId,
      source: {
        category: "refund",
        refundIds: ["re_fixture"],
        resource: "py_fixture",
      },
    });
    const customer = (
      await ctx.db.execute<{ id: string }>(sql`select id from customers`)
    ).rows[0]!;
    const purchases = await app
      .get(SupportQueries)
      .section(customer.id, "purchases", { limit: 10 });
    expect(purchases.items[0]).toMatchObject({
      affiliateAttribution: {
        affiliateId: id,
        evidence: "click",
        rateBps: 3000,
        version: "1",
        details: { tokenId: expect.any(String) },
      },
    });
    await dispute().expect(200);
    await dispute("won").expect(200);
    const decisions = (await repo.review(id, { limit: 10 })).ledger.filter(
      (e) => e.source?.category === "dispute",
    );
    expect(
      decisions.map((e) => e.amountMinor).sort((a, b) => Number(a) - Number(b)),
    ).toEqual([-1500, 1500]);
    expect(
      decisions.every(
        (e) =>
          e.purchaseId === earned.purchaseId &&
          e.source?.resource === "du_fixture" &&
          e.attribution?.evidence === "click",
      ),
    ).toBe(true);
    expect(new Set(decisions.map((e) => e.source?.eventId)).size).toBe(2);
    expect(
      JSON.stringify(await repo.history(member, { limit: 10 })),
    ).not.toMatch(/evt_|re_fixture|py_fixture|purchaseId|source|affiliateId/);
  });
  const nextSecond = () => delay(1010 - (Date.now() % 1000));
  it.each(["same_second_terms", "shortened_window"])(
    "uses the eligible coupon when the click agreement disqualifies it through %s",
    async (mode) => {
      const click = await enrollReferral(),
        couponOwner = await enrollReferral();
      const coupon = "coupon_" + key();
      await couponOwner.command("coupon", { coupon });
      await checkout(key(), click.token).expect(201);
      session.discounts = [{ coupon, promotion_code: null }];
      const offer = await click.command("terms", {
        rateBps: "4000",
        windowDays: "20",
      });
      await nextSecond();
      let paidAt = Math.floor(Date.now() / 1000);
      await click.repo.claim(
        click.member,
        click.id,
        offer.resultId,
        (await click.repo.invitations(click.member)).invitation!.claimToken,
      );
      if (mode === "shortened_window") {
        await ctx.db.execute(
          sql`update affiliate_tokens set issued_at=clock_timestamp()-interval '21 days',expires_at=clock_timestamp()+interval '9 days' where affiliate_id=${click.id}`,
        );
        await nextSecond();
        paidAt = Math.floor(Date.now() / 1000);
      }
      await nextSecond();
      await deliver(
        "checkout.session.completed",
        { id: session.id },
        undefined,
        paidAt,
      ).expect(200);
      expect(
        (
          await ctx.db.execute(
            sql`select affiliate_id,evidence from affiliate_sales`,
          )
        ).rows,
      ).toEqual([{ affiliate_id: couponOwner.id, evidence: "coupon" }]);
    },
  );

  it("fulfills and later reconciles when private affiliate identity comparisons are unavailable", async () => {
    const { repo, id, token } = await enrollReferral();
    await checkout(key(), token).expect(201);
    await nextSecond();
    const settled = Math.floor(Date.now() / 1000);
    await nextSecond();
    await ctx.db.execute(
      sql`alter table affiliate_private.identity_key rename to identity_key_unavailable`,
    );
    try {
      await deliver(
        "checkout.session.completed",
        { id: session.id },
        undefined,
        settled,
      ).expect(200);
      expect(await states()).toMatchObject([
        { purchase: "paid", license: "active" },
      ]);
    } finally {
      await ctx.db.execute(
        sql`alter table affiliate_private.identity_key_unavailable rename to identity_key`,
      );
    }
    await repo.retryPending();
    expect((await repo.review(id, { limit: 5 })).ledger[0]!.amountMinor).toBe(
      3000,
    );
  });
  it.each([
    "buyer_was_member",
    "buyer_became_member",
    "owner_changed_after",
    "owner_became_buyer",
  ] as const)(
    "preserves private sale-time identity for %s on deferred accounting",
    async (mode) => {
      const { repo, id, member, email, token } = await enrollReferral();
      const buyer = "other-" + key() + "@example.invalid";
      const hash = (address: string) =>
        customerEmailHmac(address, process.env.LICENSE_KEY_HMAC_PEPPER!);
      const isSelf =
        mode === "buyer_was_member" || mode === "owner_changed_after";
      if (mode === "owner_changed_after")
        await ctx.db.execute(
          sql`update auth_users set email=${buyer} where id=${member}`,
        );
      const paidEmail = mode === "buyer_was_member" ? email : buyer;
      session.customer_details!.email = paidEmail.toUpperCase();
      await checkout(key(), token).expect(201);
      await nextSecond();
      const settled = Math.floor(Date.now() / 1000);
      await nextSecond();
      if (mode === "owner_changed_after" || mode === "owner_became_buyer") {
        const next = mode === "owner_changed_after" ? "new-" + buyer : buyer;
        await ctx.db.execute(
          sql`update auth_users set email=${next} where id=${member}`,
        );
      }
      const failure = vi
        .spyOn(repo, "reconcile")
        .mockRejectedValue(new Error("temporary"));
      try {
        await deliver(
          "checkout.session.completed",
          { id: session.id },
          undefined,
          settled,
        ).expect(200);
      } finally {
        failure.mockRestore();
      }
      if (mode.startsWith("buyer_"))
        await ctx.db.execute(
          sql`update customers set email_hash=${hash(isSelf ? buyer : email)} where stripe_customer_id='cus_test'`,
        );
      await repo.retryPending();
      expect(
        (
          await ctx.db.execute(
            sql`select eligibility from affiliate_sales where affiliate_id=${id}`,
          )
        ).rows,
      ).toEqual([{ eligibility: isSelf ? "self_review" : "eligible" }]);
      expect(
        (
          await ctx.db.execute(
            sql`select count(*)::int as n from affiliate_entries where affiliate_id=${id}`,
          )
        ).rows[0]!.n,
      ).toBe(isSelf ? 0 : 1);
      const proof = (
        await ctx.db.execute<{ buyer_tag: string; buyer_customer_id: string }>(
          sql`select buyer_tag,buyer_customer_id from affiliate_settlement_jobs where sale`,
        )
      ).rows[0]!;
      expect(proof.buyer_tag).toMatch(/^[a-f0-9]{64}$/);
      await expect(
        ctx.db.execute(
          sql`update affiliate_settlement_jobs set buyer_tag=null where sale`,
        ),
      ).rejects.toThrow();
      const views = [
        await repo.review(id, { limit: 10 }),
        await repo.history(member, { limit: 10 }),
        await app
          .get(SupportQueries)
          .section(proof.buyer_customer_id, "purchases", { limit: 10 }),
      ];
      const serialized = JSON.stringify(views);
      expect(serialized).not.toContain(proof.buyer_tag);
      expect(serialized).not.toContain(hash(paidEmail));
      expect(serialized).not.toContain(paidEmail);
    },
  );

  it.each(["linked_at_sale", "linked_after_sale"])(
    "uses the customer account link as of settlement for %s",
    async (mode) => {
      const { repo, id, member, token } = await enrollReferral();
      const customer = key();
      await ctx.db.execute(
        sql`insert into customers(id,email_hash,display_name,stripe_customer_id) values(${customer},${"a".repeat(64)},'Example','cus_test')`,
      );
      const link = () =>
        ctx.db.execute(
          sql`insert into customer_accounts(user_id,customer_id) values(${member},${customer})`,
        );
      if (mode === "linked_at_sale") await link();
      await checkout(key(), token).expect(201);
      await nextSecond();
      const settled = Math.floor(Date.now() / 1000);
      await nextSecond();
      if (mode === "linked_after_sale") await link();
      else
        await ctx.db.execute(
          sql`delete from customer_accounts where user_id=${member}`,
        );
      await deliver(
        "checkout.session.completed",
        { id: session.id },
        undefined,
        settled,
      ).expect(200);
      expect(
        (
          await ctx.db.execute(
            sql`select eligibility from affiliate_sales where affiliate_id=${id}`,
          )
        ).rows[0]?.eligibility,
      ).toBe(mode === "linked_at_sale" ? "self_review" : "eligible");
      expect((await repo.review(id, { limit: 10 })).ledger.length).toBe(
        mode === "linked_at_sale" ? 0 : 1,
      );
    },
  );
  it.each([
    ["isk", "100", "120"],
    ["ugx", "100", "120"],
    ["mga", "1000000", "1200000"],
  ] as const)(
    "projects ISO %s minor units in both administrative views",
    async (currency, netMinor, totalMinor) => {
      const { repo, id, token } = await enrollReferral();
      await checkout(key(), token).expect(201);
      session.currency = currency;
      session.line_items!.data[0]!.currency = currency;
      (session.payment_intent as Stripe.PaymentIntent).currency = currency;
      await nextSecond();
      await completed().expect(200);
      await nextSecond();
      await repo.retryPending();
      const admin = await repo.review(id, { limit: 10 });
      const customer = (
        await ctx.db.execute<{ id: string }>(
          sql`select id from customers where stripe_customer_id='cus_test'`,
        )
      ).rows[0]!;
      const purchases = await app
        .get(SupportQueries)
        .section(customer.id, "purchases", { limit: 10 });
      expect([
        admin.ledger[0]?.attribution,
        (purchases.items[0] as { affiliateAttribution: unknown })
          .affiliateAttribution,
      ]).toEqual([
        expect.objectContaining({ netMinor, totalMinor }),
        expect.objectContaining({ netMinor, totalMinor }),
      ]);
    },
  );

  it("waits for the settlement second to close before deciding same-second revocation", async () => {
    const { repo, id, command, token } = await enrollReferral();
    await checkout(key(), token).expect(201);
    await nextSecond();
    const paidAt = Math.floor(Date.now() / 1000);
    await deliver(
      "checkout.session.completed",
      { id: session.id },
      undefined,
      paidAt,
    ).expect(200);
    await command("code", { operation: "revoke" });
    expect(
      (
        await ctx.db.execute(
          sql`select count(*)::int as n from affiliate_entries where affiliate_id=${id}`,
        )
      ).rows[0]?.n,
    ).toBe(0);
    await nextSecond();
    await repo.retryPending();
    expect(
      (
        await ctx.db.execute(
          sql`select count(*)::int as n from affiliate_entries where affiliate_id=${id}`,
        )
      ).rows[0]?.n,
    ).toBe(0);
  });
  it.each([
    "before_rotation",
    "during_suspension",
    "after_reactivation",
    "expired",
    "same_second",
  ] as const)(
    "resolves delayed %s evidence throughout the authoritative settlement second",
    async (mode) => {
      const { id, command, token } = await enrollReferral();
      const coupon = "coupon_" + key();
      await command("coupon", { coupon });
      const click = ["before_rotation", "expired", "same_second"].includes(
        mode,
      );
      await checkout(key(), click ? token : undefined).expect(201);
      if (!click) session.discounts = [{ coupon, promotion_code: null }];
      if (mode === "during_suspension" || mode === "after_reactivation")
        await command("suspend", { status: "suspended" });
      if (mode === "after_reactivation")
        await command("suspend", { status: "active" });
      if (mode === "expired")
        await ctx.db.execute(
          sql`update affiliate_tokens set expires_at=statement_timestamp() where affiliate_id=${id}`,
        );
      if (mode !== "same_second") await nextSecond();
      const paidAt =
        mode === "same_second"
          ? Number(
              (
                await ctx.db.execute(
                  sql`select floor(extract(epoch from issued_at)) as t from affiliate_tokens where affiliate_id=${id}`,
                )
              ).rows[0]!.t,
            )
          : Math.floor(Date.now() / 1000);
      await nextSecond();
      if (mode === "before_rotation")
        await command("code", { operation: "generate" });
      if (mode === "during_suspension")
        await command("suspend", { status: "active" });
      await deliver(
        "checkout.session.completed",
        { id: session.id },
        undefined,
        paidAt,
      ).expect(200);
      const credited = (
        await ctx.db.execute(
          sql`select amount::text from affiliate_entries where affiliate_id=${id}`,
        )
      ).rows;
      expect(credited).toEqual(
        ["before_rotation", "after_reactivation"].includes(mode)
          ? [{ amount: "3000" }]
          : [],
      );
    },
  );
  it.each(["paid", "no_payment_required"] as const)(
    "fulfills a fully discounted %s order without inventing a PaymentIntent",
    async (status) => {
      const { id, token } = await enrollReferral();
      await checkout(key(), token).expect(201);
      session.payment_intent = null;
      session.payment_status = status;
      session.amount_total = 0;
      session.amount_subtotal = 11000;
      Object.assign(session.line_items!.data[0]!, {
        amount_subtotal: 11000,
        amount_discount: 11000,
        amount_total: 0,
        amount_tax: 0,
      });
      session.discounts = [{ coupon: "full_offer", promotion_code: null }];
      await completed().expect(200);
      await completed().expect(200);
      expect(
        (
          await ctx.db.execute(
            sql`select p.status as purchase,l.status as license,i.payment_id,(select count(*) from delivery_outbox)::int as mail,(select count(*) from affiliate_entries where affiliate_id=${id})::int as entries from purchases p join stripe_purchase_intents i on i.purchase_id=p.id cross join licenses l`,
          )
        ).rows,
      ).toEqual([
        {
          purchase: "paid",
          license: "active",
          payment_id: null,
          mail: 1,
          entries: 0,
        },
      ]);
    },
  );
  it("rejects a zero-total session with unmatched discounts and preserves the unfulfilled intent", async () => {
    await checkout(key()).expect(201);
    session.payment_intent = null;
    session.payment_status = "no_payment_required";
    session.amount_total = 0;
    session.amount_subtotal = 11000;
    Object.assign(session.line_items!.data[0]!, {
      amount_discount: 1000,
      amount_total: 0,
      amount_tax: 0,
    });
    await completed().expect(400);
    expect(
      (await ctx.db.execute(sql`select count(*)::int as n from purchases`))
        .rows[0]?.n,
    ).toBe(0);
  });
  it.each(["click", "coupon", "self", "ambiguous"] as const)(
    "accounts for %s evidence from authoritative Stripe settlement and subsequent corrections",
    async (mode) => {
      const repo = app.get(AffiliateRepository),
        id = key(),
        member = key();
      const email = key() + "@example.invalid";
      if (mode === "self")
        session.customer_details!.email = email.toUpperCase();
      await ctx.db
        .insert(authUsers)
        .values({ id: member, email, name: "Member", emailVerified: true })
        .onConflictDoNothing();
      await ctx.db.transaction((tx) =>
        repo.invite(tx, { invitationId: id, email }),
      );
      await repo.claim(
        member,
        id,
        "1",
        (await repo.invitations(member)).invitation!.claimToken,
      );
      const coupon = "coupon_" + key();
      await repo.command(
        { actorId: member, requestId: key(), idempotencyKey: key() },
        id,
        "coupon",
        { coupon },
      );
      const token = await repo.exchange(
        (await repo.program(member)).referralCode!,
        "loopback",
      );
      const creation = checkout(key());
      if (mode === "click" || mode === "self")
        creation.set("Cookie", "carvd_referral=" + token);
      await creation.expect(201);
      expect(checkoutRequest.allow_promotion_codes).toBe(true);
      if (mode === "coupon" || mode === "ambiguous")
        session.discounts = [
          {
            coupon: null,
            promotion_code: {
              id: "promo_public",
              promotion: { type: "coupon", coupon },
            },
          },
        ] as Stripe.Checkout.Session.Discount[];
      if (mode === "ambiguous")
        session.discounts!.push({ coupon: "another", promotion_code: null });
      await nextSecond();
      await Promise.all([completed().expect(200), completed().expect(200)]);
      await nextSecond();
      await repo.retryPending();
      const snapshot = (
        await ctx.db.execute(
          sql`select version,rate_bps,window_days,hold_days,basis,eligibility,exponent,evidence from affiliate_sales where affiliate_id=${id}`,
        )
      ).rows;
      const ledger = async () =>
        (
          await ctx.db.execute(
            sql`select kind,amount::text from affiliate_entries where affiliate_id=${id} order by created_at,id`,
          )
        ).rows;
      if (mode === "ambiguous") {
        expect(snapshot).toEqual([]);
        expect(await ledger()).toEqual([]);
        return;
      }
      expect(snapshot).toEqual([
        {
          version: "1",
          rate_bps: 3000,
          window_days: 30,
          hold_days: 30,
          basis: "settled_product_net_proportional_refunds",
          eligibility: mode === "self" ? "self_review" : "eligible",
          exponent: 2,
          evidence: mode === "coupon" ? "coupon" : "click",
        },
      ]);
      if (mode === "self") {
        expect(await ledger()).toEqual([]);
        expect(
          JSON.stringify(await repo.history(member, { limit: 25 })),
        ).not.toMatch(/buyer|review|pi_test/i);
        const review = (await repo.review(id, { limit: 25 }))
          .selfReferralReviews[0]!;
        expect(review).toHaveProperty("customerId", expect.any(String));
        await refund(6000).expect(200);
        await repo.command(
          { actorId: member, requestId: key(), idempotencyKey: key() },
          id,
          "review",
          { purchaseId: review.purchaseId, decision: "approve" },
        );
        expect((await ledger()).map((r) => r.amount)).toEqual([
          "3000",
          "-1500",
        ]);
        await refund(12000).expect(200);
        expect(
          (await ledger())
            .map((r) => Number(r.amount))
            .reduce((a, b) => a + b, 0),
        ).toBe(0);
        return;
      }
      expect(await ledger()).toEqual([{ kind: "earned", amount: "3000" }]);
      await refund(6000).expect(200);
      await refund(6000).expect(200);
      await dispute().expect(200);
      await dispute("won").expect(200);
      expect((await ledger()).map((r) => r.amount)).toEqual([
        "3000",
        "-1500",
        "-1500",
        "1500",
      ]);
    },
  );
  it.each(["already_reserved", "pending_refund", "pending_dispute"] as const)(
    "serializes external payout with %s and permanently preserves exact allocations",
    async (mode) => {
      const repo = app.get(AffiliateRepository),
        member = key(),
        id = key(),
        email = key() + "@example.invalid";
      await ctx.db
        .insert(authUsers)
        .values({ id: member, email, name: "Member", emailVerified: true });
      await ctx.db.transaction((tx) =>
        repo.invite(tx, { invitationId: id, email }),
      );
      // Create a reviewed zero-hold test agreement so this real sale is immediately eligible for approval.
      const version = key();
      await ctx.db.transaction(async (tx) => {
        await tx.execute(
          sql`insert into affiliate_terms(version,agreement,disclosure,rate_bps,window_days,hold_days,basis) select ${version},agreement,disclosure,rate_bps,window_days,0,basis from affiliate_terms where version='1'`,
        );
        await tx.execute(
          sql`insert into app_profiles(user_id,role) values(${member},'affiliate')`,
        );
        await tx.execute(
          sql`insert into affiliate_members(id,user_id,version,code) values(${id},${member},${version},${key()})`,
        );
        await tx.execute(
          sql`insert into affiliate_acceptances(affiliate_id,version) values(${id},${version})`,
        );
      });
      const token = await repo.exchange(
        (await repo.program(member)).referralCode!,
        "concurrency",
      );
      await checkout(key(), token!).expect(201);
      await nextSecond();
      await completed().expect(200);
      await nextSecond();
      await repo.retryPending();
      const action = (
        name: "approve" | "payout",
        payload: Record<string, string>,
      ) =>
        repo.command(
          { actorId: member, requestId: key(), idempotencyKey: key() },
          id,
          name,
          payload,
        );
      if (mode !== "already_reserved") {
        await repo.command(
          { actorId: member, requestId: key(), idempotencyKey: key() },
          id,
          "adjust",
          { currency: "USD", amountMinor: "200", reason: "sale_correction" },
        );
      }
      await action("approve", { currency: "USD" });
      const reserveKey = key(),
        reserve = () =>
          repo.command(
            { actorId: member, requestId: key(), idempotencyKey: reserveKey },
            id,
            "reserve",
            {
              currency: "USD",
              expectedMinor: mode === "already_reserved" ? "3000" : "3200",
            },
          );
      if (mode !== "already_reserved") {
        const blocked = vi
          .spyOn(repo, "reconcile")
          .mockRejectedValue(new Error("temporary"));
        try {
          await (mode === "pending_refund" ? refund(12000) : dispute()).expect(
            200,
          );
        } finally {
          blocked.mockRestore();
        }
        await expect(reserve()).rejects.toThrow(
          "affiliate_reconciliation_pending",
        );
        await repo.retryPending();
        await expect(reserve()).rejects.toThrow();
        expect(
          (
            await repo.command(
              { actorId: member, requestId: key(), idempotencyKey: key() },
              id,
              "reserve",
              { currency: "USD", expectedMinor: "200" },
            )
          ).resultId,
        ).toBeTruthy();
        return;
      }
      const { resultId: batchId } = await reserve();
      expect((await reserve()).resultId).toBe(batchId);
      const blocked = vi
        .spyOn(repo, "reconcile")
        .mockRejectedValue(new Error("temporary"));
      try {
        await refund(12000).expect(200);
      } finally {
        blocked.mockRestore();
      }
      const payload = {
        batchId,
        currency: "USD",
        expectedMinor: "3000",
        reference: "batch-race",
        paidOn: "2026-01-01",
        method: "other",
      };
      const paid = await action("payout", payload);
      await repo.retryPending();
      expect((await action("payout", payload)).resultId).toBe(paid.resultId);
      expect((await repo.history(member, { limit: 25 })).balances).toEqual([
        {
          currency: "USD",
          pendingMinor: 0,
          paidMinor: 3000,
          approvedMinor: -3000,
        },
      ]);
      const allocations = (
        await ctx.db.execute(
          sql`select payout_id from affiliate_allocations a join affiliate_entries e on a.entry_id=e.id where e.affiliate_id=${id}`,
        )
      ).rows;
      expect(allocations).toHaveLength(1);
      for (const statement of [
        sql`delete from affiliate_entries where affiliate_id=${id}`,
        sql`truncate affiliate_entries cascade`,
        sql`update affiliate_sales set rate_bps=5000 where affiliate_id=${id}`,
      ]) {
        await expect(ctx.db.execute(statement)).rejects.toThrow();
      }
    },
  );
  it.each(["click", "coupon"])(
    "uses the %s evidence and accepted terms in effect when a delayed payment was settled",
    async (mode) => {
      const repo = app.get(AffiliateRepository),
        id = key(),
        member = key(),
        email = key() + "@example.invalid";
      await ctx.db
        .insert(authUsers)
        .values({ id: member, email, name: "Member", emailVerified: true });
      await ctx.db.transaction((tx) =>
        repo.invite(tx, { invitationId: id, email }),
      );
      await repo.claim(
        member,
        id,
        "1",
        (await repo.invitations(member)).invitation!.claimToken,
      );
      const coupon = "coupon_" + key();
      await checkout(
        key(),
        mode === "click"
          ? (await repo.exchange(
              (await repo.program(member)).referralCode!,
              "terms",
            ))!
          : undefined,
      ).expect(201);
      if (mode === "coupon")
        session.discounts = [{ coupon, promotion_code: null }];
      await nextSecond();
      const paidAt = Math.floor(Date.now() / 1000);
      // Stripe event creation has only second precision. Cross that boundary before acceptance.
      await delay(1010);
      await repo.command(
        { actorId: member, requestId: key(), idempotencyKey: key() },
        id,
        "coupon",
        { coupon },
      );
      const offer = await repo.command(
        { actorId: member, requestId: key(), idempotencyKey: key() },
        id,
        "terms",
        { rateBps: "5000", windowDays: "7" },
      );
      await repo.claim(
        member,
        id,
        offer.resultId,
        (await repo.invitations(member)).invitation!.claimToken,
      );
      await deliver(
        "checkout.session.completed",
        { id: session.id },
        undefined,
        paidAt,
      ).expect(200);
      expect(
        (
          await ctx.db.execute(
            sql`select rate_bps,version from affiliate_sales where affiliate_id=${id}`,
          )
        ).rows,
      ).toEqual(mode === "click" ? [{ rate_bps: 3000, version: "1" }] : []);
    },
  );
  it("attributes the last eligible browser click, enforces a unique coupon binding and throttles unknown codes", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://example.invalid");
    const repo = app.get(AffiliateRepository);
    const members = await Promise.all(
      [1, 2].map(async () => {
        const id = key(),
          userId = key(),
          email = key() + "@example.invalid";
        await ctx.db
          .insert(authUsers)
          .values({ id: userId, email, name: "Member", emailVerified: true });
        await ctx.db.transaction((tx) =>
          repo.invite(tx, { invitationId: id, email }),
        );
        await repo.claim(
          userId,
          id,
          "1",
          (await repo.invitations(userId)).invitation!.claimToken,
        );
        return { id, userId, code: (await repo.program(userId)).referralCode! };
      }),
    );
    const coupon = "coupon_" + key();
    const bind = (member: (typeof members)[number]) =>
      repo.command(
        { actorId: member.userId, requestId: key(), idempotencyKey: key() },
        member.id,
        "coupon",
        { coupon },
      );
    await bind(members[0]!);
    await expect(bind(members[1]!)).rejects.toThrow();
    const click = (code: string) =>
      request(app.getHttpServer())
        .post("/v1/referrals/exchange")
        .set("Host", "example.invalid")
        .set("Origin", "https://example.invalid")
        .send({ code });
    const first = (await click(members[0]!.code).expect(200))
      .get("Set-Cookie")![0]!
      .split(";")[0]!;
    const second = (
      await click(members[1]!.code).set("Cookie", first).expect(200)
    )
      .get("Set-Cookie")![0]!
      .split(";")[0]!;
    expect(
      (await click("unknown").set("Cookie", second).expect(200)).get(
        "Set-Cookie",
      ),
    ).toBeUndefined();
    await checkout(key()).set("Cookie", second).expect(201);
    session.discounts = [{ coupon, promotion_code: null }];
    await nextSecond();
    await completed().expect(200);
    await nextSecond();
    await repo.retryPending();
    expect(
      (
        await ctx.db.execute(
          sql`select affiliate_id,evidence from affiliate_sales`,
        )
      ).rows,
    ).toEqual([{ affiliate_id: members[1]!.id, evidence: "click" }]);
    for (let i = 3; i < 20; i++) await click("unknown").expect(200);
    await click("unknown").expect(429);
  });
  it("preserves checkout when referral verification fails and logs only the category", async () => {
    const fail = vi
      .spyOn(app.get(CheckoutAttribution), "resolve")
      .mockImplementationOnce(async (tx) => {
        await tx.execute(sql`select 1 / 0`);
        return null;
      });
    const warn = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => {});
    try {
      await checkout(key(), "redacted-sensitive-token").expect(201);
      expect(checkoutRequest.metadata?.attributionId).toBeUndefined();
      expect(warn.mock.calls).toContainEqual([
        "Checkout referral lookup failed.",
      ]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(
        "redacted-sensitive-token",
      );
    } finally {
      fail.mockRestore();
      warn.mockRestore();
    }
  });
  it("maps exactly one server-owned item, snapshots idempotent attribution and prevents divergent replay", async () => {
    const id = key(),
      token = "opaque-referral-fixture";
    const first = await checkout(id, token).expect(201);
    expect(first.body).toEqual({ url: session.url });
    session.status = "open";
    session.payment_status = "unpaid";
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
    expect(rows[0]!.request_hash).not.toBe(
      createHash("sha256")
        .update(JSON.stringify(["desktop-v1-perpetual", token]))
        .digest("hex"),
    );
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
  it.each([0, 2])(
    "locks the current license before the entitlement during concurrent activation after %i replacements",
    async (replacements) => {
      await checkout(key()).expect(201);
      await completed().expect(200);
      let licenseId = (
        await ctx.db.execute<{ id: string }>(sql`select id from licenses`)
      ).rows[0]!.id;
      for (let i = 0; i < replacements; i++) {
        ({ licenseId } = await app.get(AdminRepository).replaceLicense({
          licenseId,
          actorId: key(),
          requestId: key(),
          idempotencyKey: key(),
        }));
      }
      const [current] = (
        await ctx.db.execute<{ key_hmac: string; entitlement_id: string }>(
          sql`select key_hmac,entitlement_id from licenses where id=${licenseId}`,
        )
      ).rows;
      const activation = {
        keyHmac: current!.key_hmac,
        deviceIdHash: "a".repeat(64),
        deviceName: "Local device",
        at: new Date(),
      };
      let activate:
        | ReturnType<typeof ctx.licenses.activateInstallation>
        | undefined;
      let reconcile: Promise<number> | undefined;
      let licenseFirst = false;
      try {
        await ctx.db.transaction(async (gate) => {
          const gatePid = (
            await gate.execute<{ pid: number }>(
              sql`select pg_backend_pid() as pid`,
            )
          ).rows[0]!.pid;
          // Hold the grant so that the real activation is paused after taking its license lock.
          await gate.execute(
            sql`select id from entitlements where id=${current!.entitlement_id} for no key update`,
          );
          activate = ctx.licenses.activateInstallation(activation);
          const activationPid = await vi.waitFor(async () => {
            const row = (
              await ctx.db.execute<{
                pid: number;
              }>(sql`select pid from pg_stat_activity
            where datname=current_database() and ${gatePid}=any(pg_blocking_pids(pid)) and query like '%for share%'`)
            ).rows[0];
            if (!row) throw new Error("waiting for activation");
            return row.pid;
          });
          reconcile = dispute().then((r) => r.status);
          licenseFirst = await vi.waitFor(async () => {
            const row = (
              await ctx.db.execute<{ license_first: boolean }>(sql`select
            (${activationPid}=any(pg_blocking_pids(pid)) and query like '%"licenses"%') as license_first
            from pg_stat_activity where datname=current_database() and pid<>${activationPid}
            and (${gatePid}=any(pg_blocking_pids(pid)) or ${activationPid}=any(pg_blocking_pids(pid)))`)
            ).rows[0];
            if (!row) throw new Error("waiting for reconciliation");
            return row.license_first;
          });
        });
      } finally {
        // Release the gate before waiting for either operation, even on a test failure.
        await Promise.allSettled([activate, reconcile]);
      }
      expect(licenseFirst).toBe(true);
      await expect(activate).resolves.toMatchObject({ licenseId });
      await expect(reconcile).resolves.toBe(200);
      await expect(
        ctx.licenses.activateInstallation(activation),
      ).rejects.toThrow("license_disabled");
    },
  );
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
    session.status = "open";
    session.payment_status = "unpaid";
    await checkout(id).expect(201);
  });
  it("retains the database attempt count when checkout inputs conflict", async () => {
    const id = key();
    await checkout(id).expect(201);
    await checkout(id, "a".repeat(48)).expect(409);
    expect(
      (await ctx.db.execute(sql`select attempts from stripe_checkout_limits`))
        .rows,
    ).toEqual([{ attempts: 2 }]);
    const retry = await checkout(id).expect(409);
    expect(retry.headers["carvd-checkout-action"]).toBe("observe");
    expect(await ctx.db.select().from(stripePurchaseIntents)).toHaveLength(1);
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
    refunds = [refundRow(12000, "succeeded")];
    await deliver(
      "charge.refunded",
      {
        id: "py_fixture",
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
      session.status = "open";
      session.payment_status = "unpaid";
      await checkout(id).set("x-vercel-forwarded-for", "192.0.2.2").expect(201);
    } finally {
      vi.stubEnv("VERCEL", undefined);
    }
  });
  it("applies a late dispute win, including funds reinstated, independently of older loss notifications", async () => {
    await checkout(key()).expect(201);
    await completed().expect(200);
    await dispute("lost").expect(200);
    currentDispute.status = "won";
    await deliver("charge.dispute.funds_reinstated", {
      id: "du_fixture",
      charge: "py_fixture",
      payment_intent: "pi_test",
      status: "won",
    }).expect(200);
    await deliver("charge.dispute.closed", {
      id: "du_fixture",
      charge: "py_fixture",
      payment_intent: "pi_test",
      status: "lost",
    }).expect(200);
    expect(await states()).toEqual([
      { purchase: "paid", grant: "active", license: "active", refund: 0 },
    ]);
  });
  it.each(["failed", "canceled"])(
    "reconciles a %s refund from current refund identities after full and partial refunds",
    async (status) => {
      await checkout(key()).expect(201);
      await completed().expect(200);
      refunds = [
        refundRow(7000, "succeeded", "re_a"),
        refundRow(5000, "succeeded", "re_b"),
      ];
      const fire = (type: string, row: Stripe.Refund) => deliver(type, row);
      await fire("refund.created", refunds[0]!).expect(200);
      expect((await states())[0]).toMatchObject({
        license: "revoked",
        refund: 12000,
      });
      const old = { ...refunds[0]! };
      refunds[0]!.status = status;
      await fire(
        status === "failed" ? "refund.failed" : "refund.updated",
        refunds[0]!,
      ).expect(200);
      await fire("refund.created", old).expect(200);
      expect((await states())[0]).toMatchObject({
        license: "active",
        refund: 5000,
      });
      refunds[1]!.status = status;
      await fire("refund.updated", refunds[1]!).expect(200);
      expect((await states())[0]).toMatchObject({
        license: "active",
        refund: 0,
      });
      expect(
        (await ctx.db.execute(sql`select refunded_at from purchases`)).rows[0],
      ).toEqual({ refunded_at: null });
    },
  );
  it.each([
    { product: "prod_other" },
    { active: false },
    { unit_amount: 999 },
    { currency: "eur" },
    { type: "recurring" },
    { custom_unit_amount: { enabled: true } },
    { billing_scheme: "tiered" },
    { unit_amount_decimal: "11000.4" },
  ])(
    "withholds payable checkout when the retrieved price conflicts with the offer: %o",
    async (invalid) => {
      Object.assign(price, invalid);
      const create = vi.mocked(client.createSession);
      create.mockClear();
      await checkout(key()).expect(503);
      expect(create).not.toHaveBeenCalled();
    },
  );
  it.each([false, true])(
    "records the actual settlement time when unpaid completion arrives after settlement: %s",
    async (successFirst) => {
      await checkout(key()).expect(201);
      const unpaid = () =>
        deliver(
          "checkout.session.completed",
          { id: session.id, payment_status: "unpaid" },
          "evt_pending",
          1700000000,
        );
      const paid = () =>
        deliver(
          "checkout.session.async_payment_succeeded",
          { id: session.id, payment_status: "paid" },
          "evt_settled",
          1700003600,
        );
      if (successFirst) {
        await paid().expect(200);
        await unpaid().expect(200);
      } else {
        await unpaid().expect(200);
        expect(await states()).toEqual([]);
        await paid().expect(200);
      }
      expect(
        (
          await ctx.db.execute(
            sql`select extract(epoch from purchased_at)::int as paid from purchases`,
          )
        ).rows[0],
      ).toEqual({ paid: 1700003600 });
    },
  );
  it("accepts an opaque provider product ID and detects currency-specific overrides before checkout", async () => {
    vi.stubEnv("STRIPE_DESKTOP_PRODUCT_ID", "carvd_desktop");
    try {
      price.product = "carvd_desktop";
      await checkout(key()).expect(201);
      price.currency_options = {
        eur: { unit_amount: 2 },
      } as unknown as Stripe.Price["currency_options"];
      await checkout(key()).expect(503);
    } finally {
      vi.stubEnv("STRIPE_DESKTOP_PRODUCT_ID", "prod_mapped");
    }
  });
  it("retries a failed-refund notice when the provider read has not observed its terminal correction", async () => {
    await checkout(key()).expect(201);
    await completed().expect(200);
    refunds = [refundRow(12000, "succeeded")];
    await refund(12000).expect(200);
    const failed = () =>
      deliver(
        "refund.failed",
        { ...refunds[0]!, status: "failed" },
        "evt_failed_re",
      );
    await failed().expect(503);
    refunds[0]!.status = "failed";
    await failed().expect(200);
    expect((await states())[0]).toMatchObject({ refund: 0, license: "active" });
  });
  it("retries an overlapping stale provider snapshot and never overwrites a committed correction", async () => {
    await checkout(key()).expect(201);
    await completed().expect(200);
    const original = refundRow(12000, "succeeded"),
      corrected = { ...original, status: "failed" };
    refunds = [original];
    const list = client.listRefunds.bind(client);
    let entered!: () => void, released!: () => void;
    const ready = new Promise<void>((resolve) => {
        entered = resolve;
      }),
      gate = new Promise<void>((resolve) => {
        released = resolve;
      });
    vi.spyOn(client, "listRefunds")
      .mockImplementationOnce(async function* () {
        entered();
        await gate;
        yield original;
      })
      .mockImplementation(list);
    const old = () =>
      deliver(
        "charge.refunded",
        { id: "py_fixture", payment_intent: "pi_test" },
        "evt_stale_capture",
      );
    const delayed = old().then((r) => r.status);
    try {
      await Promise.race([
        ready,
        delayed.then(() => {
          throw new Error("Expected delayed hydration");
        }),
      ]);
      refunds = [corrected];
      await deliver("refund.failed", corrected).expect(200);
    } finally {
      released();
    }
    expect(await delayed).toBe(503);
    await old().expect(200);
    expect((await states())[0]).toMatchObject({ refund: 0, license: "active" });
  });
  it("waits for Stripe's authoritative late win when the event arrives before the read API", async () => {
    await checkout(key()).expect(201);
    await completed().expect(200);
    await dispute("lost").expect(200);
    const win = () =>
      deliver(
        "charge.dispute.closed",
        {
          id: "du_fixture",
          charge: "py_fixture",
          payment_intent: "pi_test",
          status: "won",
        },
        "evt_late_win",
      );
    await win().expect(503);
    currentDispute.status = "won";
    await win().expect(200);
    expect((await states())[0]).toMatchObject({
      purchase: "paid",
      license: "active",
    });
  });
  it.each(["pending", "requires_action"])(
    "retries a signed terminal refund when the live refund is %s",
    async (pending) => {
      await checkout(key()).expect(201);
      await completed().expect(200);
      refunds = [refundRow(12000, pending)];
      const id = "evt_refund_success";
      const notification = { ...refunds[0]!, status: "succeeded" };
      const redeliver = () => deliver("refund.updated", notification, id);
      await redeliver().expect(503);
      expect(
        (
          await ctx.db.execute(
            sql`select id from provider_events where event_fingerprint=${id}`,
          )
        ).rows,
      ).toHaveLength(0);
      expect(await states()).toEqual([
        { purchase: "paid", grant: "active", license: "active", refund: 0 },
      ]);
      refunds[0]!.status = "succeeded";
      await redeliver().expect(200);
      expect(
        (
          await ctx.db.execute(
            sql`select id from provider_events where event_fingerprint=${id}`,
          )
        ).rows,
      ).toHaveLength(1);
      expect(await states()).toEqual([
        {
          purchase: "refunded",
          grant: "revoked",
          license: "revoked",
          refund: 12000,
        },
      ]);
    },
  );
  it("retries a signed terminal dispute while the live dispute is under review", async () => {
    await checkout(key()).expect(201);
    await completed().expect(200);
    currentDispute.status = "under_review";
    await dispute().expect(200);
    const id = "evt_dispute_loss";
    const notification = { ...currentDispute, status: "lost" };
    const redeliver = () => deliver("charge.dispute.closed", notification, id);
    await redeliver().expect(503);
    expect(
      (
        await ctx.db.execute(
          sql`select id from provider_events where event_fingerprint=${id}`,
        )
      ).rows,
    ).toHaveLength(0);
    expect(await states()).toEqual([
      {
        purchase: "disputed",
        grant: "suspended",
        license: "disabled",
        refund: 0,
      },
    ]);
    currentDispute.status = "lost";
    await redeliver().expect(200);
    expect(
      (
        await ctx.db.execute(
          sql`select id from provider_events where event_fingerprint=${id}`,
        )
      ).rows,
    ).toHaveLength(1);
    expect(await states()).toEqual([
      { purchase: "disputed", grant: "revoked", license: "revoked", refund: 0 },
    ]);
  });
});
