import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { integrationContext } from "../../test/integration/database-helper";
import { bootstrapAdmin } from "./bootstrap-admin";

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "one-time administrator bootstrap",
  () => {
    let context: Awaited<ReturnType<typeof integrationContext>>;
    const email = "first@example.invalid";
    const secret = randomBytes(32).toString("hex");
    const digest = (value: string) =>
      createHmac("sha256", secret).update(value).digest("hex");
    const run = (expected = digest(email)) =>
      bootstrapAdmin(context.db, secret, expected);
    const add = async (address: string, verified: boolean) => {
      const id = randomUUID();
      await context.db.execute(
        sql`insert into auth_users (id,name,email,email_verified) values (${id},'User',${address},${verified})`,
      );
      return id;
    };
    beforeAll(async () => {
      context = await integrationContext();
    });
    beforeEach(async () => {
      await context.truncateFixture(
        sql`truncate auth_users, admin_bootstrap cascade`,
      );
    });
    afterAll(async () => {
      await context?.close();
    });
    it("refuses zero matches without creating a user", async () => {
      await expect(run()).rejects.toThrow();
      expect(
        (await context.db.execute(sql`select id from auth_users`)).rows,
      ).toEqual([]);
    });
    it("promotes exactly one verified normalized match and handles concurrent repeats", async () => {
      const id = await add(" First@Example.INVALID ", true);
      expect((await Promise.all([run(), run()])).sort()).toEqual([
        "already_bootstrapped",
        "promoted",
      ]);
      expect(
        (await context.db.execute(sql`select user_id, role from app_profiles`))
          .rows,
      ).toEqual([{ user_id: id, role: "admin" }]);
    });
    it.each(["multiple", "unverified", "wrong HMAC"])(
      "refuses %s and creates no profile or receipt",
      async (kind) => {
        await add(email, kind !== "unverified");
        if (kind === "multiple") await add(email.toUpperCase(), true);
        await expect(
          run(kind === "wrong HMAC" ? digest("wrong") : digest(email)),
        ).rejects.toThrow();
        expect(
          (await context.db.execute(sql`select user_id from app_profiles`))
            .rows,
        ).toEqual([]);
        expect(
          (await context.db.execute(sql`select user_id from admin_bootstrap`))
            .rows,
        ).toEqual([]);
      },
    );
    it("never bootstraps a different account or resurrects a demoted admin on repeat", async () => {
      const id = await add(email, true);
      await run();
      const other = "second@example.invalid";
      await add(other, true);
      await expect(run(digest(other))).rejects.toThrow();
      await context.db.execute(
        sql`update app_profiles set role='customer' where user_id=${id}`,
      );
      await expect(run()).rejects.toThrow();
      expect(
        (await context.db.execute(sql`select role from app_profiles`)).rows,
      ).toEqual([{ role: "customer" }]);
    });
  },
);
