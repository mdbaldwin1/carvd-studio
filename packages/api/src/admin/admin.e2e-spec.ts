import type { Response } from "supertest";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createApp } from "../main";
import { supportSession } from "../../test/helpers/support-session";
import { manifest } from "../../test/integration/database-helper";
import { activations, customers, licenses } from "../database/schema";
import { FieldEncryptionService } from "../security/field-encryption.service";

describe.skipIf(!process.env.TEST_DATABASE_URL)("protected support API", () => {
  let s: Awaited<ReturnType<typeof supportSession>>;
  let customer: string, license: string, device: string, key: string;
  const confirm = { confirm: true };
  const action = (
    path: string,
    body: object = confirm,
    token: string = randomUUID(),
  ) =>
    s
      .signed("post", "admin/" + path)
      .set("Idempotency-Key", token)
      .send(body);
  const read = (path: string) => s.signed("get", "admin/" + path);
  const search = (body: object) =>
    s.signed("post", "admin/customers/search").send(body);
  const sections = [
    "purchases",
    "entitlements",
    "licenses",
    "devices",
    "audit",
  ] as const;
  const reads = () => [
    "summary",
    "customers",
    "licenses",
    "audit",
    `customers/${customer}/certificates`,
    `customers/${customer}`,
    ...sections.map((section) => `customers/${customer}/${section}`),
  ];
  const writes = () => [
    `customers/${customer}/reveal-email`,
    `customers/${customer}/licenses`,
    ...["reveal", "replace", "revoke", "activation-limit", "resend"].map(
      (a) => `licenses/${license}/${a}`,
    ),
    `devices/${device}/deactivate`,
    "affiliate-invitations",
  ];
  beforeAll(async () => {
    s = await supportSession();
  });
  beforeEach(async () => {
    await s.context.reset();
    key = randomUUID();
    const snapshot = manifest(key);
    snapshot.instances.push({
      id: "instance-1",
      licenseId: "license-1",
      deviceName: "Cabinet workstation",
      activatedAt: "2026-01-02T00:00:00Z",
      deactivatedAt: null,
    });
    await s.context.commerce.applyLegacyManifest(snapshot, "apply");
    customer = (await s.context.db.select().from(customers))[0]!.id;
    license = (await s.context.db.select().from(licenses))[0]!.id;
    device = (await s.context.db.select().from(activations))[0]!.id;
    await s.as("admin");
  });
  afterAll(async () => {
    await s?.close();
  });
  it.each(["anonymous", "customer", "affiliate", "suspended admin"] as const)(
    "guards every administration endpoint against %s",
    async (role) => {
      if (role !== "anonymous")
        await s.as(role === "suspended admin" ? "admin" : role, {
          suspended: role === "suspended admin",
        });
      const api = role === "anonymous" ? s.api : s.signed;
      const status = role === "anonymous" ? 401 : 403;
      for (const path of reads())
        await api("get", "admin/" + path).expect(status);
      for (const path of ["customers/search", ...writes()])
        await api("post", "admin/" + path)
          .send({})
          .expect(status);
    },
  );
  it("requires recent server TOTP for every sensitive action and requires a trusted browser origin", async () => {
    await s.as("admin", { recent: false });
    await read("summary").expect(200);
    for (const path of writes())
      await action(path, {
        confirm: true,
        totpVerifiedAt: new Date().toISOString(),
      }).expect(403);
    await s.as("admin");
    await action(`licenses/${license}/revoke`)
      .set("Origin", "https://foreign.example")
      .expect(403);
  });
  it("redacts imported display names containing email from directory, detail and search responses", async () => {
    const email = "buyer@example.invalid";
    const snapshot = manifest(key);
    snapshot.customers[0]!.displayName = "Buyer <" + email + ">";
    await s.context.commerce.applyLegacyManifest(snapshot, "apply");
    for (const response of [
      await read("customers").expect(200),
      await read("customers/" + customer).expect(200),
      await search({ email }).expect(200),
    ]) {
      const row = response.body.items?.[0] ?? response.body;
      expect(row).toMatchObject({ id: customer, displayName: "" });
      expect(response.text).not.toContain(email);
    }
  });
  it("challenges only eligible administrators for recent TOTP", async () => {
    const path = `licenses/${license}/reveal`;
    for (const suspended of [true, false]) {
      await s.as(suspended ? "admin" : "customer", {
        suspended,
        recent: false,
      });
      const denied = await action(path).expect(403);
      expect(denied.headers["carvd-auth-challenge"]).toBeUndefined();
    }
    await s.as("admin", { recent: false });
    const expired = await action(path).expect(403);
    expect(expired.headers["carvd-auth-challenge"]).toBe("recent-totp");
    await read("licenses").expect(200);
  });
  it("returns protected headers on reads, validation errors, and denied access", async () => {
    for (const response of [
      await read("summary"),
      await read("customers?limit=0"),
      await s.api("get", "admin/summary"),
    ]) {
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["referrer-policy"]).toBe("no-referrer");
      expect(response.headers["content-security-policy"]).toBe(
        "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      );
    }
  });
  it("pages customer rows with stable bounded cursors and rejects other inputs", async () => {
    const rows = await s.context.db
      .insert(customers)
      .values(
        [1, 2, 3].map((i) => ({
          emailHash: String(i).repeat(64),
          displayName: "Fixture " + i,
        })),
      )
      .returning();
    const found: string[] = [];
    let cursor: string | null = null;
    do {
      const response: Response = await read("customers")
        .query({ limit: 2, ...(cursor ? { cursor } : {}) })
        .expect(200);
      const page = response.body;
      expect(page.items.length).toBeLessThanOrEqual(2);
      found.push(...page.items.map((c: { id: string }) => c.id));
      cursor = page.nextCursor;
      expect(found.length).toBeLessThanOrEqual(4);
    } while (cursor);
    expect(found).toEqual([customer, ...rows.map((r) => r.id)].sort());
    for (const query of [
      { limit: 0 },
      { limit: 101 },
      { limit: 1.5 },
      { cursor: "invalid" },
      { email: "a@example.invalid" },
    ])
      await read("customers").query(query).expect(400);
  });
  it("searches the four UTF-16 units displayed for an imported license", async () => {
    const snapshot = manifest("long-license-🪵AB");
    snapshot.licenses[0]!.id = "unicode-import";
    await s.context.commerce.applyLegacyManifest(snapshot, "apply");
    expect(
      (await read("licenses").expect(200)).body.items.map(
        (row: { keyLastFour: string }) => row.keyLastFour,
      ),
    ).toContain("🪵AB");
    expect(
      (
        await search({ customerId: customer, licenseSuffix: "🪵AB" }).expect(
          200,
        )
      ).body.items,
    ).toHaveLength(1);
    await search({ customerId: customer, licenseSuffix: "🪵ABC" }).expect(400);
  });
  it("searches by exact normalized email, provider order, UUID, and disambiguated suffix", async () => {
    await s.context.db
      .insert(customers)
      .values({ displayName: "Unrelated", emailHash: "f".repeat(64) });
    for (const body of [
      { email: " BUYER@Example.Invalid " },
      { provider: "lemonsqueezy", providerOrderId: "order-1" },
      { customerId: customer },
      { licenseSuffix: key.slice(-4), customerId: customer },
    ]) {
      const response = await search(body).expect(200);
      expect(response.body.items).toEqual([
        {
          id: customer,
          displayName: "Test Buyer",
          createdAt: expect.any(String),
        },
      ]);
    }
    for (const body of [
      { email: "other@example.invalid" },
      { provider: "stripe", providerOrderId: "order-1" },
      { customerId: customer, licenseSuffix: "zzzz" },
    ])
      expect((await search(body).expect(200)).body.items).toEqual([]);
    for (const body of [
      {},
      { email: "BUYER" },
      { providerOrderId: "order-1" },
      { licenseSuffix: key.slice(-4) },
      { emailHash: "f".repeat(64) },
    ])
      await search(body).expect(400);
  });
  it("masks a legacy suffix when that suffix would disclose the entire key", async () => {
    const short = "s" + randomUUID().slice(0, 3);
    const snapshot = manifest(short);
    snapshot.licenses[0]!.id = "short-import";
    await s.context.commerce.applyLegacyManifest(snapshot, "apply");
    for (const path of ["licenses", `customers/${customer}/licenses`]) {
      const page = (await read(path).expect(200)).body;
      const suffixes = page.items.map(
        (row: { keyLastFour: string | null }) => row.keyLastFour,
      );
      expect(suffixes).toContain(null);
      expect(suffixes).toContain(key.slice(-4));
      expect(suffixes).not.toContain(short);
    }
    expect(
      (await search({ customerId: customer, licenseSuffix: short }).expect(200))
        .body.items,
    ).toEqual([]);
  });
  it("matches a suffix and provider order on the same purchase", async () => {
    const snapshot = manifest(key);
    snapshot.orders.push({ ...snapshot.orders[0]!, id: "second-order" });
    snapshot.licenses.push({
      ...snapshot.licenses[0]!,
      id: "second-license",
      orderId: "second-order",
      key: randomUUID().slice(0, -4) + "ZZZZ",
    });
    await s.context.commerce.applyLegacyManifest(snapshot, "apply");
    const match = {
      provider: "lemonsqueezy",
      providerOrderId: "order-1",
      licenseSuffix: key.slice(-4),
    };
    expect((await search(match).expect(200)).body.items).toHaveLength(1);
    expect(
      (await search({ ...match, providerOrderId: "second-order" }).expect(200))
        .body.items,
    ).toEqual([]);
  });
  it("returns a fixed empty operations overview without claiming manifest verification", async () => {
    await s.context.reset();
    const { body } = await read("summary").expect(200);
    expect(body).toEqual({
      customers: 0,
      purchases: 0,
      totalLicenses: 0,
      recentDeliveryFailures: 0,
      recentStripePaymentFailures: 0,
      recentReconciliationFailures: 0,
      activeLicenses: 0,
      revokedLicenses: 0,
      activeDevices: 0,
      expiredDeliveryLeases: 0,
      deliveryRetrying: 0,
      unsupportedCommissionRows: 0,
      unsupportedPayoutRows: 0,
      missingCustomerEmails: 0,
      missingLicenseKeys: 0,
      deliveryPending: 0,
      deliveryHeld: 0,
      deliveryLeased: 0,
      deliveryFailed: 0,
      deliverySent: 0,
      stripeEvents: 0,
      stripePending: 0,
      stripeFulfilled: 0,
      stripeFailed: 0,
      reconciliationPending: 0,
      reconciliationRetried: 0,
      refundedPurchases: 0,
      partialRefunds: 0,
      disputedPurchases: 0,
      openDisputes: 0,
      inactiveDevices: 0,
      activeAffiliates: 0,
      suspendedAffiliates: 0,
      outstandingTerms: 0,
      pendingReviews: 0,
      reservedBatches: 0,
      recordedBatches: 0,
      balances: [],
    });
  });
  it("reports reversible Stripe delivery holds separately from actionable pending work", async () => {
    const ordinaryLicense = (
      await action(`customers/${customer}/licenses`, {
        confirm: true,
        activationLimit: 3,
      }).expect(200)
    ).body.licenseId as string;
    await s.context.db.execute(sql`
      update purchases set provider='stripe',status='refunded',refunded_at=now()
      where id=(select source_id from entitlements where id=(select entitlement_id from licenses where id=${license}))`);
    await s.context.db.execute(sql`
      update entitlements set status='revoked'
      where id=(select entitlement_id from licenses where id=${license})`);
    await s.context.db.execute(
      sql`update licenses set status='revoked',source='stripe' where id=${license}`,
    );
    await s.context.db.execute(sql`
      insert into delivery_outbox(license_id,recipient_hash,attempts) values
        (${ordinaryLicense},repeat('a',64),0),
        (${license},repeat('b',64),1)`);
    await s.context.db.execute(sql`
      insert into delivery_outbox(license_id,recipient_hash,status,available_at,lease_id) values
        (${ordinaryLicense},repeat('c',64),'leased',now()-interval '1 minute',gen_random_uuid()),
        (${license},repeat('d',64),'leased',now()-interval '1 minute',gen_random_uuid())`);

    expect((await read("summary").expect(200)).body).toMatchObject({
      deliveryPending: 1,
      deliveryHeld: 2,
      deliveryRetrying: 0,
      deliveryLeased: 1,
      expiredDeliveryLeases: 1,
    });
  });
  it("reports positive approved balances per member without offsetting another member's debt", async () => {
    for (const amount of [100, -100]) {
      const id = randomUUID();
      await s.context.db.execute(
        sql`insert into auth_users(id,email,name,email_verified,created_at,updated_at) values (${id},${id + "@example.invalid"},'Fixture',true,now(),now())`,
      );
      await s.context.db.execute(
        sql`insert into affiliate_invitations(id,email_hash,version) values (${id},${id},'1')`,
      );
      await s.context.db.execute(
        sql`insert into affiliate_members(id,user_id,version) values (${id},${id},'1')`,
      );
      await s.context.db.execute(sql`with entry as (
        insert into affiliate_entries(affiliate_id,kind,currency,amount,reason,matures_at,source)
        values (${id},'manual_adjustment','USD',${amount},'sale_correction',now(),'{"category":"manual_adjustment","resource":"fixture"}') returning id
      ) insert into affiliate_approvals(entry_id) select id from entry`);
    }
    expect((await read("summary").expect(200)).body.balances).toMatchObject([
      {
        currency: "USD",
        approvedMinor: "0",
        dueMinor: "100",
        dueMembers: "1",
        reservedMinor: "0",
      },
    ]);
  });
  it("counts recent commerce failures inside the last 24 hours only", async () => {
    const db = s.context.db;
    for (const minutes of [1439, 1441]) {
      const intent = randomUUID();
      await db.execute(
        sql`insert into delivery_outbox(license_id,recipient_hash,status,finished_at) values(${license},repeat('b',64),'failed',now()-make_interval(mins=>${minutes}))`,
      );
      await db.execute(
        sql`insert into stripe_purchase_intents(id,idempotency_hash,request_hash,offer_price,offer_product,site_origin) values(${intent},${intent},${intent},'price','product','https://example.invalid')`,
      );
      await db.execute(sql`with receipt as (insert into provider_events(provider,event_fingerprint,event_type,resource_id,payload_sha256,processed_at)
        values('stripe',${intent},'checkout.session.async_payment_failed','fixture',repeat('a',64),now()-make_interval(mins=>${minutes})) returning id)
        insert into affiliate_settlement_jobs(receipt_id,intent_id,sale,coupons,refunded,disputed,source,last_attempt_at) select id,${intent},false,'[]',0,false,'{}',now()-make_interval(mins=>${minutes}) from receipt`);
    }
    expect((await read("summary").expect(200)).body).toMatchObject({
      recentDeliveryFailures: 1,
      recentStripePaymentFailures: 1,
      recentReconciliationFailures: 1,
      deliveryFailed: 2,
      reconciliationRetried: 2,
    });
  });
  it("aggregates a large queue and exact separate currency balances without private identifiers", async () => {
    const db = s.context.db,
      affiliate = randomUUID();
    await db.execute(
      sql`insert into affiliate_invitations(id,email_hash,version) values (${affiliate},'fixture-digest','1')`,
    );
    await db.execute(
      sql`insert into affiliate_members(id,user_id,version,note) values (${affiliate},${s.userId},'1','fixture-sensitive-note')`,
    );
    await db.execute(sql`insert into affiliate_entries(affiliate_id,kind,currency,amount,reason,matures_at,source)
      values (${affiliate},'manual_adjustment','USD',9007199254740993,'sale_correction',now(),'{"category":"manual_adjustment","resource":"fixture-sensitive"}'),
             (${affiliate},'manual_adjustment','JPY',-37,'rounding_correction',now(),'{"category":"manual_adjustment","resource":"fixture-sensitive"}')`);
    await db.execute(
      sql`insert into affiliate_approvals(entry_id) select id from affiliate_entries where affiliate_id=${affiliate} and currency='JPY'`,
    );
    await db.execute(sql`insert into delivery_outbox(license_id,recipient_hash,status,finished_at,message_id)
      select ${license},repeat('c',64),'failed',now(),'private-mail-'||i from generate_series(1,1200) i`);
    await db.execute(sql`insert into provider_events(provider,event_fingerprint,event_type,resource_id,payload_sha256,processed_at)
      select 'stripe','evt_'||i,'sensitive-event-'||i,'private-resource',repeat('b',64),now() from generate_series(1,1200) i`);
    const response = await read("summary").expect(200);
    expect(response.body).toMatchObject({
      deliveryFailed: 1200,
      stripeEvents: 1200,
      balances: [
        {
          currency: "JPY",
          minorUnitDigits: 0,
          pendingMinor: "0",
          approvedMinor: "-37",
          paidMinor: "0",
          reservedMinor: "0",
        },
        {
          currency: "USD",
          minorUnitDigits: 2,
          pendingMinor: "9007199254740993",
          approvedMinor: "0",
          paidMinor: "0",
          reservedMinor: "0",
        },
      ],
    });
    expect(response.text.length).toBeLessThan(2400);
    for (const privateValue of [
      customer,
      license,
      affiliate,
      key,
      "example.invalid",
      "private-mail",
      "sensitive-event",
      "private-resource",
      "fixture-sensitive",
      "fixture-digest",
      "b".repeat(64),
    ])
      expect(response.text).not.toContain(privateValue);
  });
  it("projects customer, license, activation and audit details and aggregate counts without private columns", async () => {
    const other = await s.context.db
      .insert(customers)
      .values({ displayName: "Unrelated", emailHash: "9".repeat(64) })
      .returning();
    await action(`customers/${other[0]!.id}/licenses`, {
      confirm: true,
      activationLimit: 1,
    }).expect(200);
    await action(`licenses/${license}/activation-limit`, {
      confirm: true,
      activationLimit: 2,
    }).expect(200);
    expect((await read("summary").expect(200)).body).toMatchObject({
      customers: 2,
      totalLicenses: 2,
      purchases: 1,
      activeLicenses: 2,
      revokedLicenses: 0,
      activeDevices: 1,
      missingLicenseKeys: 0,
      missingCustomerEmails: 1,
    });
    expect((await read(`customers/${customer}`).expect(200)).body).toEqual({
      id: customer,
      displayName: "Test Buyer",
      createdAt: expect.any(String),
    });
    for (const section of sections) {
      const response = await read(`customers/${customer}/${section}`);
      expect(response.status, section).toBe(200);
      const page = response.body;
      expect(page.items.length).toBeGreaterThan(0);
      const text = JSON.stringify(page);
      expect(text).not.toMatch(
        /keyHmac|emailHash|deviceIdHash|ciphertext|authTag|nonce|legacyInstanceId|payloadHash|idempotencyHash|@example/i,
      );
      expect(text.includes(key)).toBe(false);
      expect(text.includes(other[0]!.id)).toBe(false);
      if (section === "devices")
        expect(page.items).toEqual([
          {
            id: device,
            licenseId: license,
            deviceName: "Cabinet workstation",
            activatedAt: expect.any(String),
            deactivatedAt: null,
          },
        ]);
    }
    await read("customers/" + randomUUID()).expect(404);
  });
  it("shows the authoritative cumulative refund by purchase in its settled currency", async () => {
    const path = `customers/${customer}/purchases`;
    const legacy = (await read(path).expect(200)).body.items[0];
    const [purchase] = (
      await s.context.db.execute(sql`
      insert into purchases (customer_id,plan_id,provider,provider_order_id,status,purchased_at)
      values (${customer},${legacy.planId},'stripe','support-order','paid',now()) returning id
    `)
    ).rows;
    await s.context.db.execute(sql`
      insert into stripe_purchase_intents(idempotency_hash,request_hash,offer_price,offer_product,site_origin,purchase_id,status,currency,net_amount,total_amount,refunded_amount,payment_id)
      values ('private-hash','private-request','price','product','https://example.invalid',${purchase!.id},'fulfilled','isk',20000,20000,1200,'private-payment-id')
    `);
    const response = await read(path).expect(200);
    expect(
      response.body.items.find(
        (item: { id: string }) => item.id === purchase!.id,
      ),
    ).toMatchObject({
      status: "paid",
      refundedAt: null,
      refund: {
        state: "partial",
        amountMinor: "12",
        currency: "ISK",
        currencyExponent: 0,
      },
    });
    expect(
      response.body.items.find((item: { id: string }) => item.id === legacy.id)
        .refund,
    ).toBeNull();
    expect(response.text).not.toMatch(
      /private-hash|private-request|private-payment-id/,
    );
    for (const [amount, state, minor] of [
      [0, "none", "0"],
      [20000, "full", "200"],
    ] as const) {
      await s.context.db.execute(
        sql`update stripe_purchase_intents set refunded_amount=${amount} where purchase_id=${purchase!.id}`,
      );
      const records = (await read(path).expect(200)).body.items;
      expect(
        records.find((item: { id: string }) => item.id === purchase!.id).refund,
      ).toEqual({
        state,
        amountMinor: minor,
        currency: "ISK",
        currencyExponent: 0,
      });
    }
  });
  it("pages only certificates signed for this customer and never derives issuance from imported activations", async () => {
    const path = `customers/${customer}/certificates`;
    expect((await read(path).expect(200)).body).toEqual({
      items: [],
      nextCursor: null,
    });
    vi.stubEnv("LICENSE_SIGNING_KEY_ID", "history-test");
    vi.stubEnv(
      "LICENSE_SIGNING_PRIVATE_KEY",
      generateKeyPairSync("ed25519")
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString(),
    );
    const input = {
      licenseKey: key,
      installationId: randomUUID(),
      deviceName: "Support test",
      legacyInstanceId: "instance-1",
    };
    const first = await s
      .api("post", "licenses/activate")
      .send(input)
      .expect(200);
    const second = await s
      .api("post", "licenses/activate")
      .send(input)
      .expect(200);
    await s
      .api("post", "licenses/validate")
      .send({ licenseKey: key, installationId: input.installationId })
      .expect(200);
    const [other] = await s.context.db
      .insert(customers)
      .values({ displayName: "Other", emailHash: "a".repeat(64) })
      .returning();
    expect(
      (await read(`customers/${other!.id}/certificates`).expect(200)).body
        .items,
    ).toEqual([]);
    const issuedAt = (token: string) =>
      JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString())
        .issuedAt;
    const newest = (await read(path).query({ limit: 1 }).expect(200)).body;
    const older = (
      await read(path)
        .query({ limit: 1, cursor: newest.nextCursor })
        .expect(200)
    ).body;
    for (const [page, signed] of [
      [newest, second],
      [older, first],
    ]) {
      expect(page.items).toEqual([
        {
          id: expect.any(String),
          licenseId: license,
          activationId: device,
          issuedAt: expect.any(String),
        },
      ]);
      expect(new Date(page.items[0].issuedAt).toISOString()).toBe(
        issuedAt(signed.body.certificate),
      );
    }
    expect(newest.items[0].id).not.toBe(older.items[0].id);
    expect(older.nextCursor).toBeNull();
    await read(path).query({ limit: 101 }).expect(400);
  });
  it("pages global and customer audit newest first with microsecond precision and a UUID tiebreaker", async () => {
    const [auditCustomer] = await s.context.db
      .insert(customers)
      .values({ displayName: "Audit fixture", emailHash: "c".repeat(64) })
      .returning();
    const target = auditCustomer!.id;
    const { stamp } = (
      await s.context.db.execute(
        sql`select to_char(greatest(now(),max(created_at)) + interval '1 day','YYYY-MM-DD') as stamp from admin_audit_events`,
      )
    ).rows[0]!;
    const insert = async (prefix: string, fraction: string) => {
      const id = prefix + randomUUID().slice(1);
      await s.context.db.execute(sql`
        insert into admin_audit_events(id,actor_id,action,target_type,target_id,result_id,idempotency_hash,payload_hash,request_id,metadata,created_at)
        values (${id},${s.userId},'customer.reveal-email','customer',${target},${target},encode(sha256(convert_to(${id},'UTF8')),'hex'),repeat('a',64),${id},'{}',${stamp + "T12:00:00." + fraction + "Z"}::timestamptz)
      `);
      return id;
    };
    const older = await insert("e", "123455"),
      tiedLow = await insert("1", "123456"),
      tiedHigh = await insert("f", "123456"),
      newest = await insert("0", "123457");
    const paths = ["audit", `customers/${target}/audit`];
    const firstPages = await Promise.all(
      paths.map(async (path) => ({
        path,
        first: (await read(path).query({ limit: 2 }).expect(200)).body,
      })),
    );
    await insert("c", "123458");
    for (const { path, first } of firstPages) {
      expect(first.items.map((item: { id: string }) => item.id)).toEqual([
        newest,
        tiedHigh,
      ]);
      const second = (
        await read(path)
          .query({ limit: 2, cursor: first.nextCursor })
          .expect(200)
      ).body;
      expect(second.items.map((item: { id: string }) => item.id)).toEqual([
        tiedLow,
        older,
      ]);
      for (const cursor of [
        "invalid",
        newest,
        `2026-02-31T00:00:00.000000Z_${newest}`,
      ])
        await read(path).query({ cursor }).expect(400);
    }
  });
  it("commits one reveal audit before decrypting, refuses replay, and returns only the requested plaintext", async () => {
    const decrypt = vi.spyOn(s.app.get(FieldEncryptionService), "decrypt");
    const token = randomUUID();
    const path = `licenses/${license}/reveal`;
    await s.context.db.execute(
      sql`alter table admin_audit_events add constraint task4_interrupt_reveal check (action <> 'license.reveal') not valid`,
    );
    try {
      const denied = await action(path, confirm, token).expect(500);
      expect(denied.text.includes(key)).toBe(false);
      expect(decrypt).not.toHaveBeenCalled();
    } finally {
      await s.context.db.execute(
        sql`alter table admin_audit_events drop constraint task4_interrupt_reveal`,
      );
      decrypt.mockRestore();
    }
    const results = await Promise.all([
      action(path, confirm, token),
      action(path, confirm, token),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 200)!.body).toEqual({ key });
    const events = await s.context.db.execute(
      sql`select * from admin_audit_events where action='license.reveal' and actor_id=${s.userId} and target_id=${license}`,
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]!.metadata).toEqual({});
    expect(JSON.stringify(events.rows).includes(key)).toBe(false);
    expect(
      (await action(`customers/${customer}/reveal-email`).expect(200)).body,
    ).toEqual({ email: " Buyer@Example.invalid " });
  });
  it("requires strict confirmation and idempotency before every sensitive action", async () => {
    for (const path of writes()) {
      const fields =
        path.endsWith("/licenses") || path.endsWith("/activation-limit")
          ? { activationLimit: 2 }
          : path === "affiliate-invitations"
            ? { email: "affiliate@example.invalid" }
            : {};
      await action(path, { ...fields, confirm: false }).expect(400);
      await action(path, {
        ...fields,
        confirm: true,
        actorId: "forged",
      }).expect(400);
      await s
        .signed("post", "admin/" + path)
        .send({ ...fields, confirm: true })
        .expect(400);
      await action(path, { ...fields, confirm: true }, "bad key").expect(400);
    }
  });
  it("issues and replaces once, preserving the historical warning and honoring the mutation payload", async () => {
    const token = randomUUID(),
      path = `customers/${customer}/licenses`;
    const issue = () =>
      action(path, { confirm: true, activationLimit: 3 }, token).expect(200);
    const [a, b] = await Promise.all([issue(), issue()]);
    expect(a.body).toEqual({ licenseId: b.body.licenseId });
    await action(path, { confirm: true, activationLimit: 4 }, token).expect(
      409,
    );
    const replace = `licenses/${a.body.licenseId}/replace`;
    const next = (await action(replace, confirm, token).expect(200)).body;
    expect(next).toEqual({
      licenseId: expect.any(String),
      offlineCertificatesRemainValid: true,
    });
    expect((await action(replace, confirm, token).expect(200)).body).toEqual(
      next,
    );
    expect(
      (
        await s.context.db
          .select()
          .from(licenses)
          .where(eq(licenses.id, a.body.licenseId))
      )[0]!.status,
    ).toBe("revoked");
    await action(`customers/${randomUUID()}/licenses`, {
      confirm: true,
      activationLimit: 3,
    }).expect(404);
  });
  it("returns canonical target IDs on first execution and retries", async () => {
    for (const [path, body, field, id] of [
      [
        `licenses/${license.toUpperCase()}/activation-limit`,
        { confirm: true, activationLimit: 3 },
        "licenseId",
        license,
      ],
      [
        `licenses/${license.toUpperCase()}/revoke`,
        confirm,
        "licenseId",
        license,
      ],
      [
        `devices/${device.toUpperCase()}/deactivate`,
        confirm,
        "deviceId",
        device,
      ],
    ] as const) {
      const token = randomUUID();
      const first = (await action(path, body, token).expect(200)).body;
      expect(first[field]).toBe(id);
      expect((await action(path, body, token).expect(200)).body).toEqual(first);
    }
  });
  it("keeps limit, revocation and device deactivation authoritative on a fresh provider replay", async () => {
    const next = manifest(key),
      token = randomUUID();
    next.licenses[0]!.sourceUpdatedAt = "2026-12-01T00:00:00Z";
    next.instances.push({
      id: "instance-1",
      licenseId: "license-1",
      deviceName: "Cabinet workstation",
      activatedAt: "2026-01-02T00:00:00Z",
      deactivatedAt: null,
    });
    const limit = `licenses/${license}/activation-limit`;
    await action(limit, { confirm: true, activationLimit: 3 }, token).expect(
      200,
    );
    await action(limit, { confirm: true, activationLimit: 4 }, token).expect(
      409,
    );
    const deactivate = `devices/${device}/deactivate`;
    for (let i = 0; i < 2; i++)
      await action(deactivate, confirm, token).expect(200);
    await action(`licenses/${license}/revoke`, confirm, token).expect(200);
    await s.context.commerce.applyLegacyManifest(next, "apply");
    expect((await s.context.db.select().from(licenses))[0]).toMatchObject({
      activationLimit: 3,
      status: "revoked",
    });
    expect(
      (await s.context.db.select().from(activations))[0]!.deactivatedAt,
    ).toBeInstanceOf(Date);
    const events = await s.context.db.execute(
      sql`select action,metadata from admin_audit_events where actor_id=${s.userId} and target_id in (${license},${device}) and idempotency_hash=encode(sha256(convert_to(${token},'UTF8')),'hex')`,
    );
    expect(events.rows).toHaveLength(3);
  });
  it("queues an idempotent resend and audits only available commands", async () => {
    await action("affiliate-invitations", {
      confirm: true,
      email: "new@example.invalid",
    }).expect(200);
    const token = randomUUID();
    const resend = () =>
      action(`licenses/${license}/resend`, confirm, token).expect(200);
    const first = (await resend()).body;
    expect((await resend()).body).toEqual(first);
    expect(
      (
        await s.context.db.execute(
          sql`select id from delivery_outbox where license_id=${license}`,
        )
      ).rows,
    ).toEqual([{ id: first.deliveryId }]);
    const receipts = await s.context.db.execute(
      sql`select count(*)::int as count from admin_audit_events where actor_id=${s.userId} and idempotency_hash=encode(sha256(convert_to(${token},'UTF8')),'hex') and action in ('affiliate.invite','license.resend')`,
    );
    expect(receipts.rows[0]!.count).toBe(1);
  });
  it("writes invitation and resend adapter effects and receipts in one transaction, including retry after audit failure", async () => {
    const affiliate = s.app.get<
      import("../affiliates/affiliates.service").AffiliateProgramPort
    >("CARVD_AFFILIATE_PROGRAM");
    const delivery = s.app.get<import("./admin.service").DeliveryOutboxPort>(
      "CARVD_DELIVERY_OUTBOX",
    );
    const marker = randomUUID(),
      email = randomUUID() + "@example.invalid";
    const invite = vi
      .spyOn(affiliate, "invite")
      .mockImplementation(async (tx, input) => {
        if (input.email !== email)
          throw new Error("unexpected normalized address");
        await tx.execute(
          sql`insert into products(id,code,name) values (${input.invitationId},${marker},'test invitation')`,
        );
      });
    const enqueue = vi
      .spyOn(delivery, "enqueueResend")
      .mockImplementation(async (tx, id) => {
        if (id !== license) throw new Error("unexpected license");
        const attempt = randomUUID();
        await tx.execute(
          sql`insert into products(id,code,name) values (${attempt},${marker + "-resend"},'test delivery')`,
        );
        return attempt;
      });
    const token = randomUUID();
    const submit = () =>
      action(
        "affiliate-invitations",
        { confirm: true, email: email.toUpperCase() },
        token,
      );
    try {
      await s.context.db.execute(
        sql`alter table admin_audit_events add constraint task4_interrupt_invite check (action <> 'affiliate.invite') not valid`,
      );
      try {
        await submit().expect(500);
      } finally {
        await s.context.db.execute(
          sql`alter table admin_audit_events drop constraint task4_interrupt_invite`,
        );
      }
      expect(
        (
          await s.context.db.execute(
            sql`select id from products where code=${marker}`,
          )
        ).rows,
      ).toHaveLength(0);
      const results = await Promise.all([
        submit().expect(200),
        submit().expect(200),
      ]);
      expect(results[0]!.body).toEqual({
        invitationId: results[1]!.body.invitationId,
      });
      expect(
        (
          await s.context.db.execute(
            sql`select id from products where code=${marker}`,
          )
        ).rows,
      ).toEqual([{ id: results[0]!.body.invitationId }]);
      await action(
        "affiliate-invitations",
        { confirm: true, email: "different@example.invalid" },
        token,
      ).expect(409);
      const queue = () =>
        action(`licenses/${license}/resend`, confirm, token).expect(200);
      const delivery = (await queue()).body;
      expect((await queue()).body).toEqual(delivery);
      expect(
        (
          await s.context.db.execute(
            sql`select id from products where code=${marker + "-resend"}`,
          )
        ).rows,
      ).toEqual([{ id: delivery.deliveryId }]);
      const audits = (
        await s.context.db.execute(
          sql`select * from admin_audit_events where actor_id=${s.userId} and idempotency_hash=encode(sha256(convert_to(${token},'UTF8')),'hex') and action in ('affiliate.invite','license.resend')`,
        )
      ).rows;
      expect(audits).toHaveLength(2);
      expect(JSON.stringify(audits).includes(email)).toBe(false);
    } finally {
      invite.mockRestore();
      enqueue.mockRestore();
    }
  });
  it("keeps restored legacy keys private when the HMAC pepper is misconfigured", async () => {
    const short = "s" + randomUUID().slice(0, 3);
    const snapshot = manifest(short);
    snapshot.licenses[0]!.id = "short-restored";
    await s.context.commerce.applyLegacyManifest(snapshot, "apply");
    const issued = (
      await action(`customers/${customer}/licenses`, {
        confirm: true,
        activationLimit: 1,
      }).expect(200)
    ).body.licenseId;
    const nativeSuffix = (
      await s.context.db
        .select({ suffix: licenses.keyLastFour })
        .from(licenses)
        .where(eq(licenses.id, issued))
    )[0]!.suffix;
    const original = process.env.LICENSE_KEY_HMAC_PEPPER!;
    vi.stubEnv("LICENSE_KEY_HMAC_PEPPER", randomUUID());
    const restored = await createApp();
    try {
      await restored.init();
      for (const path of ["licenses", `customers/${customer}/licenses`]) {
        const rows = (
          await s.signed("get", "admin/" + path, restored).expect(200)
        ).body.items;
        const suffixes = rows.map(
          (row: { keyLastFour: string | null }) => row.keyLastFour,
        );
        expect.soft(suffixes.includes(short)).toBe(false);
        expect(suffixes).toContain(key.slice(-4));
        expect(suffixes).toContain(nativeSuffix);
      }
      const find = (suffix: string) =>
        s
          .signed("post", "admin/customers/search", restored)
          .send({ customerId: customer, licenseSuffix: suffix })
          .expect(200);
      expect((await find(short)).body.items).toHaveLength(0);
      expect((await find(key.slice(-4))).body.items).toHaveLength(1);
    } finally {
      await restored.close();
      vi.stubEnv("LICENSE_KEY_HMAC_PEPPER", original);
    }
  });
  it("keeps pre-migration imported suffixes hidden until a verified apply", async () => {
    await s.context.db.update(licenses).set({ keySuffixSafe: false });
    const list = async () =>
      (await read("licenses").expect(200)).body.items[0].keyLastFour;
    const find = async () =>
      (
        await search({
          customerId: customer,
          licenseSuffix: key.slice(-4),
        }).expect(200)
      ).body.items;
    expect(await list()).toBeNull();
    expect(await find()).toEqual([]);
    await s.context.commerce.applyLegacyManifest(manifest(key), "dry-run");
    expect(await list()).toBeNull();
    const wrong = manifest(randomUUID());
    await expect(
      s.context.commerce.applyLegacyManifest(wrong, "apply"),
    ).resolves.toMatchObject({
      ok: false,
      conflicts: expect.arrayContaining([
        expect.objectContaining({ code: "key_collision" }),
      ]),
    });
    expect(await list()).toBeNull();
    await s.context.commerce.applyLegacyManifest(manifest(key), "apply");
    expect(await list()).toBe(key.slice(-4));
    expect(await find()).toHaveLength(1);
  });
  it("limits repeated invitations by recipient even when the creation key changes", async () => {
    const invite = (email: string) =>
      action("affiliate-invitations", { confirm: true, email });
    for (let i = 0; i < 3; i++)
      await invite("Join@Example.Invalid").expect(200);
    await invite("join@example.invalid").expect(429);
    await invite("other@example.invalid").expect(200);
  });
  it.each(["reveal", "resend", "reveal-email"] as const)(
    "throttles fresh %s keys on one target across two application instances",
    async (method) => {
      const second = await createApp();
      await second.init();
      const servers = [s.app, second];
      const path =
        method === "reveal-email"
          ? `customers/${customer}/reveal-email`
          : `licenses/${license}/${method}`;
      try {
        const responses = await Promise.all(
          Array.from({ length: 6 }, (_, i) =>
            s
              .signed("post", "admin/" + path, servers[i % 2])
              .set("Idempotency-Key", randomUUID())
              .send(confirm),
          ),
        );
        expect(responses.filter((r) => r.status === 429)).toHaveLength(3);
        expect(responses.filter((r) => r.status === 200)).toHaveLength(3);
      } finally {
        await second.close();
      }
    },
  );
  it("limits actor actions across distinct targets while allowing completed retries", async () => {
    const second = await createApp();
    await second.init();
    const servers = [s.app, second];
    const path = `licenses/${license}/activation-limit`,
      token = randomUUID(),
      body = { confirm: true, activationLimit: 2 };
    try {
      const first = (await action(path, body, token).expect(200)).body;
      const responses = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          s
            .signed(
              "post",
              `admin/licenses/${randomUUID()}/activation-limit`,
              servers[i % 2],
            )
            .set("Idempotency-Key", randomUUID())
            .send(body),
        ),
      );
      expect(responses.filter((r) => r.status === 429)).toHaveLength(1);
      expect(responses.filter((r) => r.status === 404)).toHaveLength(11);
      expect((await action(path, body, token).expect(200)).body).toEqual(first);
      await action(path, { confirm: true, activationLimit: 4 }, token).expect(
        409,
      );
      await action(path, body).expect(429);
      await action(`licenses/${license}/reveal`).expect(200);
      await s.context.db.execute(
        sql`update admin_command_attempts set attempted_at=clock_timestamp()-interval '61 seconds' where actor_id=${s.userId}`,
      );
      await action(path, body).expect(200);
    } finally {
      await second.close();
    }
  });
});
