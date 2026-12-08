import { ConflictException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { AffiliateRepository } from "../database/affiliate.repository";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { supportSession } from "../../test/helpers/support-session";

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "affiliate self service",
  () => {
    let s: Awaited<ReturnType<typeof supportSession>>;
    beforeAll(async () => {
      s = await supportSession();
    });
    afterAll(async () => {
      await s?.close();
    });
    it("restricts both reads to the affiliate role, and suspended access to personal history", async () => {
      for (const path of ["affiliate/program", "affiliate/history"]) {
        await s.api("get", path).expect(401);
        for (const role of ["customer", "admin"] as const) {
          await s.as(role);
          await s.signed("get", path).expect(403);
        }
      }
      await s.as("affiliate", { suspended: true });
      await s.signed("get", "affiliate/program").expect(403);
      await s
        .signed("get", "affiliate/history")
        .query({ userId: "someone-else" })
        .expect(400);
      const result = await s.signed("get", "affiliate/history").expect(200);
      expect(result.headers["cache-control"]).toBe("no-store");
      expect(result.headers["referrer-policy"]).toBe("no-referrer");
    });

    it("claims the signed-in user's invitation and sets only an eligible host-only referral cookie", async () => {
      const repo = s.app.get(AffiliateRepository);
      const id = randomUUID(),
        email = (
          await s.context.db.execute<{ email: string }>(
            sql`select email from auth_users where id=${s.userId}`,
          )
        ).rows[0]!.email;
      await s.as("customer");
      await s.context.db.transaction((tx) =>
        repo.invite(tx, { invitationId: id, email }),
      );
      const invitation = (
        await s.signed("get", "affiliate/invitation").expect(200)
      ).body.invitation;
      expect(invitation).toMatchObject({
        id,
        version: "1",
        agreement: expect.any(String),
        disclosure: expect.any(String),
      });
      await s
        .signed("post", "affiliate/claim")
        .send({
          invitationId: id,
          agreementVersion: "1",
          claimToken: invitation.claimToken,
          accept: true,
        })
        .expect(200);
      const program = (await s.signed("get", "affiliate/program").expect(200))
        .body;
      expect(program.agreement).toBe(invitation.agreement);
      const exchange = (code: string) =>
        s.api("post", "referrals/exchange").send({ code });
      await exchange(program.referralCode)
        .set("Origin", "https://untrusted.invalid")
        .expect(403);
      const first = await exchange(program.referralCode).expect(200);
      const second = await exchange(program.referralCode).expect(200);
      expect(first.body).toEqual({ accepted: true });
      const cookie = second.get("Set-Cookie")![0]!;
      expect(cookie).toMatch(/^carvd_referral=[a-zA-Z0-9_-]{43};/);
      for (const attribute of [
        "HttpOnly",
        "Secure",
        "SameSite=Lax",
        "Max-Age=2592000",
      ])
        expect(cookie).toContain(attribute);
      expect(cookie).not.toContain("Domain=");
      expect(cookie).not.toEqual(first.get("Set-Cookie")![0]);
      expect(
        (await exchange("unknown").expect(200)).get("Set-Cookie"),
      ).toBeUndefined();
      await s.as("admin", { recent: false });
      await s
        .signed("post", `admin/affiliates/${id}/status`)
        .set("Idempotency-Key", randomUUID())
        .send({ confirm: true, status: "suspended" })
        .expect(403);
      await s.as("affiliate");
      await s.signed("get", "admin/affiliates").expect(403);
      const credentials = {
        name: "Affiliate admin",
        email: randomUUID() + "@example.invalid",
        password: randomUUID(),
      };
      await s.api("post", "auth/sign-up/email").send(credentials).expect(200);
      await s.context.db.execute(
        sql`update auth_users set email_verified=true where email=${credentials.email}`,
      );
      // Establish the fixture session before enabling its synthetic completed TOTP challenge.
      const loggedIn = await s
        .api("post", "auth/sign-in/email")
        .send(credentials)
        .expect(200);
      const adminId = loggedIn.body.user.id as string;
      const adminCookie = loggedIn
        .get("Set-Cookie")!
        .find((c) => c.includes("session_token="))!
        .split(";")[0]!;
      await s.context.db.execute(
        sql`insert into app_profiles(user_id,role) values(${adminId},'admin')`,
      );
      await s.context.db.execute(
        sql`update auth_users set two_factor_enabled=true where id=${adminId}`,
      );
      await s.context.db.execute(
        sql`update auth_sessions set totp_verified_at=now() where user_id=${adminId}`,
      );
      {
        const change = (path: string, data: Record<string, unknown>) =>
          s
            .api("post", `admin/affiliates/${id}/${path}`)
            .set("Cookie", adminCookie)
            .set("Idempotency-Key", randomUUID())
            .send({ confirm: true, ...data });
        await change("coupon", { coupon: "first-" + id }).expect(200);
        await change("code", { operation: "revoke" }).expect(200);
        expect(
          (await exchange(program.referralCode).expect(200)).get("Set-Cookie"),
        ).toBeUndefined();
        await change("code", { operation: "generate" }).expect(200);
        const refreshed = (
          await s.signed("get", "affiliate/program").expect(200)
        ).body;
        expect(refreshed.referralCode).not.toBe(program.referralCode);
        await change("note", { note: "disclosure_follow_up" }).expect(200);
        expect(
          (await s.signed("get", "affiliate/program").expect(200)).body,
        ).not.toHaveProperty("note");
        await change("adjust", {
          currency: "USD",
          amountMinor: "100",
          reason: "sale_correction",
          bankAccount: "forbidden",
        }).expect(400);
        await change("adjust", {
          currency: "MGA",
          amountMinor: "10",
          reason: "sale_correction",
        }).expect(200);
        await change("status", { status: "suspended" }).expect(200);
        const detail = await s
          .api("get", `admin/affiliates/${id}`)
          .set("Cookie", adminCookie)
          .expect(200);
        expect(detail.body.suspended).toBe(true);
        expect(detail.body.balances).toContainEqual(
          expect.objectContaining({ currency: "MGA", minorUnitDigits: 2 }),
        );
        expect(
          (await exchange(program.referralCode).expect(200)).get("Set-Cookie"),
        ).toBeUndefined();
        await s.signed("get", "affiliate/history").expect(200);
        await s.signed("get", "affiliate/program").expect(403);
        await change("status", { status: "active" }).expect(200);
        expect(
          await s.context.db.transaction((tx) =>
            repo.resolve(tx, cookie.split(";")[0]!.split("=")[1]),
          ),
        ).toBeNull();
      }
    });
    it("marks only the pending reconciliation reservation conflict for a safe refresh", async () => {
      await s.as("admin");
      const command = vi.spyOn(s.app.get(AffiliateRepository), "command");
      try {
        for (const [message, expected] of [
          ["affiliate_reconciliation_pending", "reconciliation-pending"],
          ["private message", undefined],
        ] as const) {
          command.mockRejectedValueOnce(new ConflictException(message));
          const result = await s
            .signed(
              "post",
              `admin/affiliates/${randomUUID()}/payout-reservations`,
            )
            .set("Idempotency-Key", randomUUID())
            .send({ confirm: true, currency: "USD", expectedMinor: "10" })
            .expect(409);
          expect(result.headers["carvd-affiliate-action"]).toBe(expected);
          expect(JSON.stringify(result.body)).not.toContain(message);
        }
      } finally {
        command.mockRestore();
      }
    });
    it("scopes history to the authenticated owner and projects only public affiliate fields", async () => {
      const port = s.app.get("CARVD_AFFILIATE_PROGRAM");
      const foreignId = "foreign-user";
      const hidden = {
        email: "private@example.invalid",
        paymentId: "pi_private",
        fraudReason: "review",
        licenseKey: "private-key",
      };
      const history = vi
        .spyOn(port, "history")
        .mockImplementation(async (userId) => {
          if (userId !== s.userId)
            return {
              items: [{ ...hidden, id: foreignId }],
              nextCursor: null,
              balances: [],
            };
          return {
            items: [
              {
                id: "sale-1",
                kind: "sale",
                occurredAt: "2026-11-01",
                currency: "USD",
                amountMinor: 350,
                status: "pending",
                ...hidden,
              },
            ],
            nextCursor: null,
            balances: [
              {
                currency: "USD",
                pendingMinor: 350,
                approvedMinor: 0,
                paidMinor: 0,
                ...hidden,
              },
            ],
            ...hidden,
          };
        });
      const program = vi
        .spyOn(port, "program")
        .mockImplementation(async (userId) => {
          if (userId !== s.userId) throw new Error("wrong owner");
          return {
            agreementVersion: "1",
            rateBps: 3000,
            attributionWindowDays: 30,
            referralCode: "carpenter",
            complimentaryLicenseId: null,
            ...hidden,
          };
        });
      try {
        await s.as("affiliate");
        expect(
          (await s.signed("get", "affiliate/program").expect(200)).body,
        ).toEqual({
          agreementVersion: "1",
          rateBps: 3000,
          attributionWindowDays: 30,
          referralCode: "carpenter",
          complimentaryLicenseId: null,
        });
        await s.as("affiliate", { suspended: true });
        const page = (
          await s.signed("get", "affiliate/history?limit=1").expect(200)
        ).body;
        expect(page).toEqual({
          items: [
            {
              id: "sale-1",
              kind: "sale",
              occurredAt: "2026-11-01",
              currency: "USD",
              amountMinor: 350,
              status: "pending",
            },
          ],
          nextCursor: null,
          balances: [
            {
              currency: "USD",
              minorUnitDigits: 2,
              pendingMinor: 350,
              approvedMinor: 0,
              paidMinor: 0,
            },
          ],
        });
      } finally {
        history.mockRestore();
        program.mockRestore();
      }
    });
  },
);
