import { createHmac, timingSafeEqual } from "node:crypto";
import { eq, gt, sql } from "drizzle-orm";
import { Configuration } from "../config/configuration";
import { LazyNeonDatabase, type Database } from "../database/database.provider";
import { adminBootstrap, appProfiles, authUsers } from "../database/schema";

export async function bootstrapAdmin(
  database: Database,
  secret: string,
  expectedHmac: string,
) {
  const refuse = () => new Error("Administrator bootstrap refused");
  if (Buffer.byteLength(secret) < 32 || !/^[0-9a-f]{64}$/.test(expectedHmac))
    throw refuse();
  const expected = Buffer.from(expectedHmac, "hex");
  return database.transaction(async (tx) => {
    // A one-time operator command. Freeze identity/profile writes for a stable
    // uniqueness decision and serialize concurrent promotions until commit.
    await tx.execute(sql`lock table auth_users in share mode`);
    await tx.execute(sql`lock table app_profiles in share row exclusive mode`);
    let candidate: string | undefined, cursor: string | undefined;
    for (;;) {
      const rows: { id: string; email: string; verified: boolean }[] = await tx
        .select({
          id: authUsers.id,
          email: authUsers.email,
          verified: authUsers.emailVerified,
        })
        .from(authUsers)
        .where(cursor === undefined ? undefined : gt(authUsers.id, cursor))
        .orderBy(authUsers.id)
        .limit(250);
      for (const row of rows) {
        const digest = createHmac("sha256", secret)
          .update(row.email.trim().toLowerCase())
          .digest();
        if (!timingSafeEqual(digest, expected)) continue;
        if (candidate !== undefined || !row.verified) throw refuse();
        candidate = row.id;
      }
      if (rows.length < 250) break;
      cursor = rows[rows.length - 1]!.id;
    }
    if (candidate === undefined) throw refuse();
    const [receipt] = await tx.select().from(adminBootstrap);
    const [profile] = await tx
      .select()
      .from(appProfiles)
      .where(eq(appProfiles.userId, candidate));
    if (receipt) {
      if (
        receipt.userId === candidate &&
        profile?.role === "admin" &&
        !profile.suspended
      )
        return "already_bootstrapped";
      throw refuse();
    }
    const [alreadyAdmin] = await tx
      .select({ id: appProfiles.userId })
      .from(appProfiles)
      .where(eq(appProfiles.role, "admin"))
      .limit(1);
    if (alreadyAdmin || profile?.suspended) throw refuse();
    await tx
      .insert(appProfiles)
      .values({ userId: candidate, role: "admin" })
      .onConflictDoUpdate({
        target: appProfiles.userId,
        set: { role: "admin" },
      });
    await tx.insert(adminBootstrap).values({ userId: candidate });
    return "promoted";
  });
}

async function main() {
  const configuration = new Configuration();
  const { secret, expected } = configuration.adminBootstrap;
  const access = new LazyNeonDatabase(configuration);
  try {
    process.stdout.write(
      (await bootstrapAdmin(access.get(), secret, expected)) + "\n",
    );
  } finally {
    await access.onApplicationShutdown();
  }
}
if (require.main === module)
  main().catch(() => {
    process.stderr.write("Administrator bootstrap failed\n");
    process.exitCode = 1;
  });
