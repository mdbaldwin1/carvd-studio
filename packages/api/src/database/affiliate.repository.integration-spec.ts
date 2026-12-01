import { operationalSummary } from "../admin/operational-summary";
import { settlementIdentityHmac } from "../affiliates/referral-token.service";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  integrationContext,
  manifest,
} from "../../test/integration/database-helper";
import { createApp } from "../main";
import { AdminRepository } from "./admin.repository";
import { AffiliateRepository } from "./affiliate.repository";
import { authUsers } from "./schema";

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "first-party affiliate accounting",
  () => {
    let ctx: Awaited<ReturnType<typeof integrationContext>>,
      app: Awaited<ReturnType<typeof createApp>>,
      repo: AffiliateRepository;
    let email: string, user: string, affiliate: string;
    beforeAll(async () => {
      ctx = await integrationContext();
      await ctx.reset();
      process.env.DATABASE_URL = ctx.databaseUrl;
      app = await createApp();
      await app.init();
      repo = app.get(AffiliateRepository);
    });
    beforeEach(async () => {
      email = randomUUID() + "@example.invalid";
      user = randomUUID();
      affiliate = randomUUID();
      await ctx.db
        .insert(authUsers)
        .values({ id: user, email, name: "Member", emailVerified: false });
    });
    afterAll(async () => {
      await app?.close();
      await ctx?.close();
    });
    it("requires an invitation, matching verified identity and explicit version acceptance; keeps referrals revocable and scoped", async () => {
      await expect(
        repo.claim(user, affiliate, "1", "absent"),
      ).rejects.toThrow();
      await ctx.db.transaction((tx) =>
        repo.invite(tx, { invitationId: affiliate, email }),
      );
      await expect(
        repo.claim(user, affiliate, "1", "absent"),
      ).rejects.toThrow();
      await ctx.db.execute(
        sql`update auth_users set email_verified=true where id=${user}`,
      );
      await expect(
        repo.claim(user, affiliate, "unknown", "fake"),
      ).rejects.toThrow();
      const invite = (await repo.invitations(user)).invitation!;
      expect(invite.claimToken).toMatch(/^[a-zA-Z0-9_-]{43}$/);
      const stored = (
        await ctx.db.execute(
          sql`select * from affiliate_invitations where id=${affiliate}`,
        )
      ).rows;
      expect(JSON.stringify(stored)).not.toContain(invite.claimToken);
      await expect(repo.claim(user, affiliate, "1", "bad")).rejects.toThrow();
      await repo.claim(
        user,
        affiliate,
        "1",
        (await repo.invitations(user)).invitation!.claimToken,
      );
      await expect(
        repo.claim(user, affiliate, "1", invite.claimToken),
      ).rejects.toThrow();
      const info = await repo.program(user);
      expect(info).toMatchObject({
        agreementVersion: "1",
        rateBps: 3000,
        attributionWindowDays: 30,
        complimentaryLicenseId: null,
      });
      const exchange = await repo.exchange(info.referralCode!, "loopback");
      expect(exchange).toMatch(/^[\w-]{43}$/);
      expect(await repo.exchange("no-such-code", "loopback")).toBeNull();
      const resolve = () =>
        ctx.db.transaction((tx) => repo.resolve(tx, exchange!));
      expect(await resolve()).toBeTruthy();
      const tokens = (
        await ctx.db.execute(
          sql`select * from affiliate_tokens where affiliate_id=${affiliate}`,
        )
      ).rows;
      expect(JSON.stringify(tokens)).not.toContain(exchange);
      await ctx.db.execute(
        sql`update affiliate_tokens set expires_at=issued_at where affiliate_id=${affiliate}`,
      );
      expect(await resolve()).toBeNull();
    });
    it("resolves a historical complimentary grant through replacements on the portal and new or retried commands", async () => {
      await ctx.db.transaction((tx) =>
        repo.invite(tx, { invitationId: affiliate, email }),
      );
      await ctx.db.execute(
        sql`update auth_users set email_verified=true where id=${user}`,
      );
      await repo.claim(
        user,
        affiliate,
        "1",
        (await repo.invitations(user)).invitation!.claimToken,
      );
      const context = () => ({
        actorId: user,
        requestId: randomUUID(),
        idempotencyKey: randomUUID(),
      });
      const initial = context();
      const replay = () =>
        repo.command(initial, affiliate, "complimentary", {
          createCustomer: "true",
        });
      const original = (await replay()).resultId;
      const admin = app.get(AdminRepository);
      const middle = (
        await admin.replaceLicense({ ...context(), licenseId: original })
      ).licenseId;
      const current = (
        await admin.replaceLicense({ ...context(), licenseId: middle })
      ).licenseId;
      // Retain the historical anchor found on memberships written before this fix.
      await ctx.db.execute(
        sql`update affiliate_members set complimentary_license_id=${original} where id=${affiliate}`,
      );
      expect
        .soft((await repo.program(user)).complimentaryLicenseId)
        .toBe(current);
      expect.soft(await replay()).toEqual({ resultId: current });
      expect
        .soft(await repo.command(context(), affiliate, "complimentary", {}))
        .toEqual({ resultId: current });
      const receipts = await ctx.db
        .execute(sql`select result_id from admin_audit_events
        where target_id=${affiliate} and action='affiliate.complimentary' order by created_at`);
      expect
        .soft(receipts.rows)
        .toEqual([{ result_id: original }, { result_id: current }]);
      const counts = async () =>
        (
          await ctx.db.execute(sql`select
        (select count(*) from licenses where entitlement_id=(select entitlement_id from licenses where id=${original}))::int as keys,
        (select count(*) from delivery_outbox where license_id=${original})::int as jobs`)
        ).rows;
      expect(await counts()).toEqual([{ keys: 3, jobs: 1 }]);

      // A malformed historical link must never expose a key from a different grant.
      const owner = (
        await ctx.db.execute<{ customer_id: string }>(
          sql`select customer_id from licenses where id=${current}`,
        )
      ).rows[0]!;
      const unrelated = (
        await admin.issueLicense({
          ...context(),
          customerId: owner.customer_id,
          activationLimit: 1,
        })
      ).licenseId;
      await ctx.db.execute(
        sql`update licenses set status='revoked',replaced_by_license_id=${unrelated} where id=${current}`,
      );
      expect((await repo.program(user)).complimentaryLicenseId).toBeNull();
      await expect(replay()).rejects.toThrow();
      await expect(
        repo.command(context(), affiliate, "complimentary", {}),
      ).rejects.toThrow();
      expect(await counts()).toEqual([{ keys: 3, jobs: 1 }]);
    });
    it("requires fresh acceptance before custom terms take effect and preserves the complimentary license after suspension", async () => {
      await ctx.db.transaction((tx) =>
        repo.invite(tx, { invitationId: affiliate, email }),
      );
      await ctx.db.execute(
        sql`update auth_users set email_verified=true where id=${user}`,
      );
      await repo.claim(
        user,
        affiliate,
        "1",
        (await repo.invitations(user)).invitation!.claimToken,
      );
      const command = (
        action: "terms" | "complimentary" | "suspend",
        data: Record<string, string>,
      ) =>
        repo.command(
          {
            actorId: user,
            requestId: randomUUID(),
            idempotencyKey: randomUUID(),
          },
          affiliate,
          action,
          data,
        );
      const offer = await command("terms", {
        rateBps: "3500",
        windowDays: "45",
      });
      expect((await repo.program(user)).rateBps).toBe(3000);
      const offered = (await repo.invitations(user)).invitation!;
      expect(offered).toMatchObject({ id: affiliate, version: offer.resultId });
      await repo.claim(user, affiliate, offered.version, offered.claimToken);
      const program = await repo.program(user);
      expect(program).toMatchObject({
        rateBps: 3500,
        attributionWindowDays: 45,
      });
      const token = await repo.exchange(program.referralCode!, "custom");
      expect(
        (
          await ctx.db.execute(
            sql`select round(extract(epoch from(expires_at-issued_at))/86400)::int as days from affiliate_tokens where affiliate_id=${affiliate}`,
          )
        ).rows,
      ).toEqual([{ days: 45 }]);
      expect(token).toBeTruthy();
      await expect(command("complimentary", {})).rejects.toThrow();
      const first = await command("complimentary", { createCustomer: "true" });
      const again = await command("complimentary", {});
      expect(again).toEqual(first);
      expect((await repo.program(user)).complimentaryLicenseId).toBe(
        first.resultId,
      );
      await command("suspend", { status: "suspended" });
      expect(
        (
          await ctx.db.execute(
            sql`select status from licenses where id=${first.resultId}`,
          )
        ).rows,
      ).toEqual([{ status: "active" }]);
      expect(
        (
          await ctx.db.execute(
            sql`select license_id from delivery_outbox where license_id=${first.resultId}`,
          )
        ).rowCount,
      ).toBe(1);
      expect(
        (
          await ctx.db.execute(
            sql`select version from affiliate_acceptances where affiliate_id=${affiliate} order by accepted_at`,
          )
        ).rows,
      ).toEqual([{ version: "1" }, { version: offer.resultId }]);
    });
    it("snapshots sale terms and reconciles duplicate, disputed and refunded purchases without rewriting paid allocations", async () => {
      await ctx.db.transaction((tx) =>
        repo.invite(tx, { invitationId: affiliate, email }),
      );
      await ctx.db.execute(
        sql`update auth_users set email_verified=true where id=${user}`,
      );
      await repo.claim(
        user,
        affiliate,
        "1",
        (await repo.invitations(user)).invitation!.claimToken,
      );
      await ctx.commerce.applyLegacyManifest(manifest(), "apply");
      const purchase = (
        await ctx.db.execute<{ id: string }>(
          sql`select id from purchases where provider='lemonsqueezy'`,
        )
      ).rows[0]!.id;
      await ctx.db.execute(
        sql`update purchases set purchased_at=now()+interval '2 seconds' where id=${purchase}`,
      );
      const code = (await repo.program(user)).referralCode!;
      const token = await repo.exchange(code, "loopback");
      const attribution = await ctx.db.transaction((tx) =>
        repo.resolve(tx, token!),
      );
      const sale = {
        purchaseId: purchase,
        buyerCustomerId: (
          await ctx.db.execute<{ id: string }>(
            sql`select customer_id as id from purchases where id=${purchase}`,
          )
        ).rows[0]!.id,
        buyerTag: settlementIdentityHmac(
          process.env.LICENSE_KEY_HMAC_PEPPER!,
          "a".repeat(64),
        ),
        attributionId: attribution,
        couponIds: [],
        currency: "usd",
        net: 10001,
        total: 12000,
        refunded: 0,
        disputed: false,
        source: {
          category: "sale" as const,
          eventId: "evt_fixture",
          resource: "cs_fixture",
        },
      };
      const reconcile = (updates: Partial<typeof sale> = {}) =>
        ctx.db.transaction((tx) => repo.reconcile(tx, { ...sale, ...updates }));
      await Promise.all([reconcile(), reconcile()]);
      expect((await repo.history(user, { limit: 25 })).balances).toEqual([
        { currency: "USD", pendingMinor: 3000, approvedMinor: 0, paidMinor: 0 },
      ]);
      const act = (
        action:
          | "reserve"
          | "abandon"
          | "approve"
          | "payout"
          | "adjust"
          | "suspend"
          | "terms",
        data: Record<string, string>,
        key = randomUUID(),
      ) =>
        repo.command(
          { actorId: user, idempotencyKey: key, requestId: randomUUID() },
          affiliate,
          action,
          data,
        );
      await expect(act("approve", { currency: "USD" })).rejects.toThrow();
      await expect(
        act("adjust", { currency: "USD", amountMinor: "50", reason: "" }),
      ).rejects.toThrow();
      await act("adjust", {
        currency: "JPY",
        amountMinor: "55",
        reason: "rounding_correction",
      });
      await act("approve", { currency: "JPY" });
      const abandoned = (
        await act("reserve", { currency: "JPY", expectedMinor: "55" })
      ).resultId;
      await expect(
        act("reserve", { currency: "JPY", expectedMinor: "55" }),
      ).rejects.toThrow();
      await act("abandon", { currency: "JPY", batchId: abandoned });
      const batchId = (
        await act("reserve", { currency: "JPY", expectedMinor: "55" })
      ).resultId;
      expect(await operationalSummary(ctx.db)).toMatchObject({
        reservedBatches: 1,
        recordedBatches: 0,
        balances: expect.arrayContaining([
          {
            currency: "JPY",
            minorUnitDigits: 0,
            pendingMinor: "0",
            approvedMinor: "55",
            reservedMinor: "55",
            dueMinor: "0",
            dueMembers: "0",
            paidMinor: "0",
          },
        ]),
      });
      await expect(
        act("payout", {
          currency: "JPY",
          batchId,
          reference: "batch-mismatch",
          expectedMinor: "56",
          method: "other",
          paidOn: "2026-01-01",
        }),
      ).rejects.toThrow();
      const payoutKey = randomUUID();
      const paid = await Promise.all([
        act(
          "payout",
          {
            currency: "JPY",
            batchId,
            reference: "batch-1",
            expectedMinor: "55",
            method: "bank_transfer",
            paidOn: "2026-01-01",
          },
          payoutKey,
        ),
        act(
          "payout",
          {
            currency: "JPY",
            batchId,
            reference: "batch-1",
            expectedMinor: "55",
            method: "bank_transfer",
            paidOn: "2026-01-01",
          },
          payoutKey,
        ),
      ]);
      expect(paid[0]).toEqual(paid[1]);
      expect(await operationalSummary(ctx.db)).toMatchObject({
        reservedBatches: 0,
        recordedBatches: 1,
        balances: expect.arrayContaining([
          {
            currency: "JPY",
            minorUnitDigits: 0,
            pendingMinor: "0",
            approvedMinor: "0",
            reservedMinor: "0",
            paidMinor: "55",
            dueMinor: "0",
            dueMembers: "0",
          },
        ]),
      });
      expect(
        (
          await ctx.db.execute(
            sql`select payout_method,paid_on::text from affiliate_entries where id=${paid[0]!.resultId}`,
          )
        ).rows,
      ).toEqual([{ payout_method: "bank_transfer", paid_on: "2026-01-01" }]);
      const payoutHistory = (
        await repo.history(user, { limit: 25 })
      ).items.find((item) => item.kind === "payout");
      expect(payoutHistory).toMatchObject({
        paidOn: "2026-01-01",
        method: "bank_transfer",
      });
      expect(payoutHistory).not.toHaveProperty("reference");
      const adminReview = await repo.review(affiliate, { limit: 25 });
      expect(adminReview.ledger.find((e) => e.kind === "payout")).toMatchObject(
        { reference: "batch-1", paidOn: "2026-01-01", method: "bank_transfer" },
      );
      await act("adjust", {
        currency: "EUR",
        amountMinor: "15",
        reason: "sale_correction",
      });
      await act("approve", { currency: "EUR" });
      const unallocated = (
        await ctx.db.execute<{ id: string }>(
          sql`select id from affiliate_entries where affiliate_id=${affiliate} and currency='EUR'`,
        )
      ).rows[0]!.id;
      await expect(
        ctx.db.execute(
          sql`insert into affiliate_allocations(entry_id,payout_id) values(${unallocated},${paid[0]!.resultId})`,
        ),
      ).rejects.toThrow();
      await act("terms", { rateBps: "4500", windowDays: "14" });
      const offered = (await repo.invitations(user)).invitation!;
      await repo.claim(user, affiliate, offered.version, offered.claimToken);
      expect((await repo.program(user)).rateBps).toBe(4500);
      expect(
        (
          await ctx.db.execute(
            sql`select rate_bps,window_days,version from affiliate_sales where purchase_id=${purchase}`,
          )
        ).rows,
      ).toEqual([{ rate_bps: 3000, window_days: 30, version: "1" }]);
      await reconcile({ refunded: 6000 });
      await reconcile({ refunded: 6000 });
      const balance = async () =>
        (await repo.history(user, { limit: 25 })).balances;
      expect(await balance()).toContainEqual({
        currency: "USD",
        pendingMinor: 1500,
        approvedMinor: 0,
        paidMinor: 0,
      });
      await reconcile({ disputed: true });
      await reconcile({ refunded: 6000 });
      expect(await balance()).toContainEqual({
        currency: "USD",
        pendingMinor: 1500,
        approvedMinor: 0,
        paidMinor: 0,
      });
      expect(await balance()).toContainEqual({
        currency: "JPY",
        pendingMinor: 0,
        approvedMinor: 0,
        paidMinor: 55,
      });
      await expect(
        ctx.db.execute(
          sql`update affiliate_entries set amount=1 where affiliate_id=${affiliate}`,
        ),
      ).rejects.toThrow();
      const licenses = (
        await ctx.db.execute(sql`select id,status from licenses`)
      ).rows;
      await act("suspend", { status: "suspended" });
      expect(await repo.exchange(code, "loopback")).toBeNull();
      expect(
        (await ctx.db.execute(sql`select id,status from licenses`)).rows,
      ).toEqual(licenses);
      expect(
        (await repo.history(user, { limit: 25 })).items.length,
      ).toBeGreaterThan(1);
    });
  },
);
