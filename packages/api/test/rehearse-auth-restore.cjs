const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const request = require("supertest");
const { sql } = require("drizzle-orm");
const { migrate } = require("drizzle-orm/neon-serverless/migrator");
const { parseDatabaseArgument } = require("../scripts/migrate.ts");
const { integrationContext } = require("./integration/database-helper.ts");

let stage = "validating the loopback configuration";
async function rehearse() {
  const original = new URL(
    parseDatabaseArgument(["--database-env", "TEST_DATABASE_URL"]),
  );
  // The named loopback database is used only to create and remove disposable siblings.
  assert.equal(original.hostname, "127.0.0.1");
  const maintenance = original.pathname.slice(1);
  assert.match(maintenance, /^[a-zA-Z0-9_]+_test$/);
  const cliEnv = {
    ...process.env,
    PGHOST: original.hostname,
    PGHOSTADDR: original.hostname,
    PGPORT: original.port || "5432",
    PGOPTIONS: "",
    ...(original.username && { PGUSER: decodeURIComponent(original.username) }),
    ...(original.password && {
      PGPASSWORD: decodeURIComponent(original.password),
    }),
  };
  delete cliEnv.PGSERVICE;
  const pg = (command, args) =>
    execFileSync(command, args, { env: cliEnv, stdio: "pipe" });
  const suffix = randomBytes(8).toString("hex");
  const donor = "carvd_before_" + suffix + "_test";
  const restored = "carvd_restored_" + suffix + "_test";
  const databases = [];
  const host = "api.carvd.example";
  const origin = "https://www.carvd.example";
  const identity = {
    email: "restore-reader@example.invalid",
    name: "Restore rehearsal",
    password: randomBytes(24).toString("hex"),
  };
  const newPassword = randomBytes(24).toString("hex");
  Object.assign(process.env, {
    NODE_ENV: "test",
    CARVD_DEPLOYMENT_ENV: "preview",
    BETTER_AUTH_URL: "https://" + host,
    BETTER_AUTH_TRUSTED_ORIGINS: origin,
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    AUTH_SMTP_URL: "smtps://mail.example.invalid",
    AUTH_EMAIL_FROM: "accounts@example.invalid",
  });
  // Never contact a provider. This rehearsal uses the built API and real PostgreSQL.
  let lastMail;
  const resetToken = () =>
    new URL(lastMail.text.match(/https:\/\/\S+/)[0]).hash.slice(
      "#reset=".length,
    );
  require("nodemailer").createTransport = () => ({
    sendMail: async (message) => {
      lastMail = message;
    },
  });
  const { createApp } = require("../dist/main.js");
  const directory = mkdtempSync(join(tmpdir(), "carvd-auth-restore-"));
  const dump = join(directory, "snapshot.dump");
  let context, app, cookie;
  async function start(name, initialize = false) {
    const target = new URL(original);
    target.pathname = "/" + name;
    target.search = "";
    process.env.TEST_DATABASE_URL = target.href;
    context = await integrationContext();
    process.env.DATABASE_URL = context.databaseUrl;
    if (initialize)
      await migrate(context.db, {
        migrationsFolder: resolve(__dirname, "../drizzle"),
      });
    app = await createApp();
    await app.init();
  }
  async function stop() {
    try {
      if (app) await app.close();
    } finally {
      app = null;
      if (context) await context.close();
      context = null;
    }
  }
  const post = (route) =>
    request(app.getHttpServer())
      .post("/v1/auth/" + route)
      .set("Host", host)
      .set("Origin", origin);
  const get = (route, credential = cookie) =>
    request(app.getHttpServer())
      .get(route)
      .set("Host", host)
      .set("Cookie", credential);
  const cookieOf = (reply) => {
    const line = reply
      .get("Set-Cookie")
      ?.find((value) => value.includes("session_token="));
    assert.ok(line, "Expected a session cookie.");
    return line.split(";")[0];
  };
  try {
    stage = "creating disposable databases";
    for (const name of [donor, restored]) {
      pg("createdb", ["--maintenance-db", maintenance, name]);
      databases.push(name);
    }
    delete process.env.AUTH_RESTORE_LOCK;
    stage = "creating the pre-snapshot session";
    await start(donor, true);
    await post("sign-up/email").send(identity).expect(200);
    await context.db.execute(sql`update auth_users set email_verified=true`);
    await context.db.execute(
      sql`insert into app_profiles (user_id,role) select id,'admin' from auth_users on conflict(user_id) do update set role='admin'`,
    );
    cookie = cookieOf(await post("sign-in/email").send(identity).expect(200));
    await get("/v1/admin/summary").expect(200);
    await post("request-password-reset")
      .send({ email: identity.email })
      .expect(200);
    await context.db.execute(
      sql`insert into auth_verifications(id,identifier,value,expires_at) values ('fixture-device','trust-device-fixture','fixture',now()+interval '1 hour')`,
    );
    const snapshotToken = resetToken();
    pg("pg_dump", ["-Fc", "-f", dump, donor]);

    stage = "changing the password and withdrawing administrative access";
    // This change history represents the independent post-snapshot evidence an operator needs.
    await post("change-password")
      .set("Cookie", cookie)
      .send({ currentPassword: identity.password, newPassword })
      .expect(200);
    await context.db.execute(sql`update app_profiles set role='customer'`);
    await context.db.execute(
      sql`update auth_users set email='reconciled-reader@example.invalid'`,
    );
    const evidence = (
      await context.db.execute(
        sql`select a.password,p.role,u.email from auth_accounts a join app_profiles p on p.user_id=a.user_id join auth_users u on u.id=a.user_id where a.provider_id='credential'`,
      )
    ).rows;
    assert.equal(evidence.length, 1);
    assert.equal(evidence[0].role, "customer");
    await post("sign-out").set("Cookie", cookie).send({}).expect(200);
    assert.equal((await get("/v1/auth/get-session").expect(200)).body, null);
    await stop();

    stage = "restoring the isolated copy";
    process.env.AUTH_RESTORE_LOCK = "true";
    pg("pg_restore", ["--exit-on-error", "--no-owner", "-d", restored, dump]);
    await start(restored);
    await get("/v1/auth/get-session").expect(503);
    await get("/v1/admin/summary").expect(503);
    assert.equal(
      (await context.db.execute(sql`select count(*)::int n from auth_sessions`))
        .rows[0].n,
      1,
    );
    assert.ok(
      (
        await context.db.execute(
          sql`select count(*)::int n from auth_verifications`,
        )
      ).rows[0].n >= 2,
    );
    pg("psql", [
      "-v",
      "ON_ERROR_STOP=1",
      "-d",
      restored,
      "-f",
      resolve(__dirname, "../scripts/quarantine-restored-auth.sql"),
    ]);
    delete process.env.AUTH_RESTORE_LOCK;
    lastMail = undefined;
    await get("/v1/auth/get-session").expect(503);
    await get("/v1/admin/summary").expect(503);
    await post("sign-in/email").send(identity).expect(503);
    await post("request-password-reset")
      .send({ email: identity.email })
      .expect(503);
    assert.equal(lastMail, undefined);
    assert.deepEqual(
      (
        await context.db.execute(
          sql`select (select count(*)::int from auth_sessions) sessions,(select count(*)::int from auth_verifications) challenges,(select count(*)::int from auth_restore_quarantines) held`,
        )
      ).rows,
      [{ sessions: 0, challenges: 0, held: 1 }],
    );

    stage = "reconciling the post-snapshot identity";
    await context.db.transaction(async (tx) => {
      await tx.execute(
        sql`update auth_accounts set password=${evidence[0].password} where provider_id='credential'`,
      );
      await tx.execute(
        sql`update app_profiles set role=${evidence[0].role}::application_role`,
      );
      await tx.execute(
        sql`update auth_users set email=${evidence[0].email} where email=${identity.email}`,
      );
      await tx.execute(
        sql`delete from auth_restore_quarantines where user_id=(select id from auth_users where email=${evidence[0].email} and email_verified=true)`,
      );
      await post("request-password-reset")
        .send({ email: identity.email })
        .expect(503);
      await post("request-password-reset")
        .send({ email: evidence[0].email })
        .expect(503);
      assert.equal(lastMail, undefined);
    });
    assert.equal((await get("/v1/auth/get-session").expect(200)).body, null);
    await post("reset-password")
      .send({ token: snapshotToken, newPassword })
      .expect(400);
    await post("request-password-reset")
      .send({ email: identity.email })
      .expect(200);
    assert.equal(lastMail, undefined);
    await post("sign-in/email")
      .send({ ...identity, email: evidence[0].email })
      .expect(401);
    const login = () =>
      post("sign-in/email").send({
        ...identity,
        email: evidence[0].email,
        password: newPassword,
      });
    let signed = await login();
    if (signed.status === 429) {
      const seconds = Number(signed.get("X-Retry-After"));
      assert.ok(Number.isInteger(seconds) && seconds >= 0 && seconds <= 60);
      await new Promise((resume) => setTimeout(resume, (seconds + 1) * 1000));
      signed = await login();
    }
    assert.equal(signed.status, 200);
    const freshCookie = cookieOf(signed);
    assert.equal(
      (await get("/v1/auth/get-session", freshCookie).expect(200)).body.user
        .email,
      evidence[0].email,
    );
    await get("/v1/admin/summary", freshCookie).expect(403);
    await get("/v1/admin/summary").expect(401);
    await post("request-password-reset")
      .send({ email: evidence[0].email })
      .expect(200);
    assert.equal(lastMail.to, evidence[0].email);
    await post("reset-password")
      .send({
        token: resetToken(),
        newPassword: randomBytes(24).toString("hex"),
      })
      .expect(200);
    console.log(
      "Restore rehearsal passed. Revoked browser access stayed closed and the reconciled account required its current password and retained its reduced role.",
    );
  } finally {
    try {
      await stop();
    } finally {
      rmSync(directory, { recursive: true, force: true });
      for (const name of databases.reverse())
        pg("dropdb", ["--maintenance-db", maintenance, name]);
    }
  }
}
rehearse().catch((error) => {
  // App responses, verification URLs and connection strings must stay out of logs.
  const statuses = String(error.message).match(
    /^expected (\d+) [^\n]*?, got (\d+) /,
  );
  const location = String(error.stack).match(
    /rehearse-auth-restore\.cjs:(\d+):/,
  );
  console.error(
    "Restore rehearsal failed while " + stage + ".",
    statuses
      ? "Expected HTTP " + statuses[1] + ", received " + statuses[2] + "."
      : error.name || "Error",
    "Rehearsal line",
    location?.[1] || "unknown",
  );
  process.exitCode = 1;
});
