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
      const result = await s.signed("get", "affiliate/history").expect(503);
      expect(result.headers["cache-control"]).toBe("no-store");
      expect(result.headers["referrer-policy"]).toBe("no-referrer");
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
