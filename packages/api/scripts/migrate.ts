import { Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import { migrate } from "drizzle-orm/neon-serverless/migrator";
import { resolve } from "node:path";

export function parseDatabaseArgument(
  args: string[],
  testMode = false,
): string {
  if (args.length !== 2 || args[0] !== "--database" || !args[1])
    throw new Error("--database is required");
  let target: URL;
  try {
    target = new URL(args[1]);
  } catch {
    throw new Error("Invalid database URL");
  }
  if (!["postgres:", "postgresql:"].includes(target.protocol))
    throw new Error("Invalid database URL");
  if (
    testMode &&
    (target.hostname !== "127.0.0.1" || !target.pathname.endsWith("_test"))
  )
    throw new Error("Disposable loopback test database required");
  return args[1];
}
async function main() {
  const url = parseDatabaseArgument(
    process.argv.slice(2),
    Boolean(process.env.TEST_DATABASE_URL),
  );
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
