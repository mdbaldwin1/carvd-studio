import { Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import { migrate } from "drizzle-orm/neon-serverless/migrator";
import { resolve } from "node:path";

export function parseDatabaseArgument(
  args: string[],
  env: Record<string, string | undefined> = process.env,
): string {
  if (
    args.length !== 2 ||
    args[0] !== "--database-env" ||
    !["DATABASE_URL", "TEST_DATABASE_URL"].includes(args[1] ?? "")
  )
    throw new Error("--database-env is required");
  const url = env[args[1]!];
  if (!url) throw new Error("Database environment variable required");
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new Error("Invalid database URL");
  }
  if (!["postgres:", "postgresql:"].includes(target.protocol))
    throw new Error("Invalid database URL");
  if (
    (args[1] === "TEST_DATABASE_URL" || Boolean(env.TEST_DATABASE_URL)) &&
    (target.hostname !== "127.0.0.1" || !target.pathname.endsWith("_test"))
  )
    throw new Error("Disposable loopback test database required");
  return url;
}
async function main() {
  const url = parseDatabaseArgument(process.argv.slice(2), process.env);
  const pool = new Pool({ connectionString: url });
  try {
    await migrate(drizzle(pool), {
      migrationsFolder: resolve(__dirname, "../drizzle"),
    });
  } finally {
    await pool.end();
  }
}
if (require.main === module) {
  main().catch(() => {
    process.stderr.write("Database migration failed\n");
    process.exitCode = 1;
  });
}
