import { URLSearchParams } from "node:url";
import {
  Controller,
  Get,
  Module,
  Post,
  Req,
  UseGuards,
  type INestApplication,
} from "@nestjs/common";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { authVerifications } from "../database/schema";
import { inspect } from "node:util";
import { AppModule } from "../app.module";
import type { AuthenticatedRequest } from "./auth";
import { AuthModule } from "./auth.module";
import { RecentAdminAuthGuard } from "./recent-auth.guard";
import { RequireRole } from "./roles.decorator";
import { createHmac, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import request from "supertest";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createApp } from "../main";
import { integrationContext } from "../../test/integration/database-helper";

const transport = vi.hoisted(() => ({
  sendMail: vi
    .fn<(mail: { to: string; text: string }) => Promise<void>>()
    .mockResolvedValue(undefined),
}));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => transport },
}));
@Controller("probe")
@RequireRole("admin")
class ProtectedProbe {
  @Get()
  read(@Req() request: AuthenticatedRequest) {
    return { actor: request.auth.userId };
  }
  @Post()
  @UseGuards(RecentAdminAuthGuard)
  update() {
    return { ok: true };
  }
}
@Module({ imports: [AppModule, AuthModule], controllers: [ProtectedProbe] })
class ApplicationWithProbe {}

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "Better Auth HTTP boundary",
  () => {
    let context: Awaited<ReturnType<typeof integrationContext>>;
    let app: INestApplication;
    const host = "api.carvd.example";
    const origin = "https://www.carvd.example";
    const credentials = {
      email: "reader@example.invalid",
      name: "Reader",
      password: randomBytes(24).toString("hex"),
    };
    const body = (path: string) =>
      request(app.getHttpServer())
        .post("/v1/auth/" + path)
        .set("Host", host)
        .set("Origin", origin);
    beforeAll(async () => {
      context = await integrationContext();
    });
    beforeEach(async () => {
      vi.stubEnv("DATABASE_URL", context.databaseUrl);
      vi.stubEnv("CARVD_DEPLOYMENT_ENV", "preview");
      vi.stubEnv("VERCEL_ENV", undefined);
      vi.stubEnv("BETTER_AUTH_URL", "https://" + host);
      vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
      vi.stubEnv("BETTER_AUTH_TRUSTED_ORIGINS", origin);
      vi.stubEnv("AUTH_SMTP_URL", "smtps://mail.example.invalid");
      vi.stubEnv("AUTH_EMAIL_FROM", "accounts@example.invalid");
      transport.sendMail.mockClear();
      app = await createApp(ApplicationWithProbe);
      await app.init();
    });
    afterEach(async () => {
      await app?.close();
      vi.unstubAllEnvs();
    });
    afterAll(async () => {
      await context?.close();
    });
    it("handles trusted credentialed preflights before the licensing parser", async () => {
      const reply = await request(app.getHttpServer())
        .options("/v1/auth/sign-in/email")
        .set("Host", host)
        .set("Origin", origin)
        .set("Access-Control-Request-Method", "POST")
        .expect(204);
      expect(reply.headers["access-control-allow-origin"]).toBe(origin);
      expect(reply.headers["access-control-allow-credentials"]).toBe("true");
    });
    it("rejects untrusted hosts and origins including sibling preview origins", async () => {
      await body("sign-in/email")
        .set("Host", "other.example")
        .send(credentials)
        .expect(403);
      await body("sign-in/email")
        .set("Origin", "https://sibling.vercel.app")
        .send(credentials)
        .expect(403);
      await body("sign-in/email").unset("Origin").send(credentials).expect(403);
    });
    it("fails closed for insecure and non-origin website configuration", async () => {
      for (const value of [
        "https://www.carvd.example/path",
        "http://www.carvd.example",
      ]) {
        vi.stubEnv("BETTER_AUTH_TRUSTED_ORIGINS", value);
        await request(app.getHttpServer())
          .get("/v1/auth/ok")
          .set("Host", host)
          .expect(503);
      }
    });
    it("rejects an implicit Better Auth wildcard in hosted configuration", async () => {
      vi.stubEnv("BETTER_AUTH_TRUSTED_ORIGINS", "https://*.example");
      await request(app.getHttpServer())
        .get("/v1/auth/ok")
        .set("Host", host)
        .expect(503);
    });
    it("contains unexpected database failures before console logging request secrets", async () => {
      const marker = randomBytes(32).toString("hex");
      const capture = vi
        .spyOn(globalThis.console, "error")
        .mockImplementation(() => {});
      await context.db.execute(
        sql`alter table auth_verifications rename column value to fixture_unavailable`,
      );
      try {
        const failure = await body("reset-password").send({
          token: marker,
          newPassword: randomBytes(16).toString("hex"),
        });
        expect(failure.status).toBeGreaterThanOrEqual(500);
        expect(inspect(capture.mock.calls, { depth: 8 }).includes(marker)).toBe(
          false,
        );
        expect(failure.text.includes(marker)).toBe(false);
      } finally {
        capture.mockRestore();
        await context.db.execute(
          sql`alter table auth_verifications rename column fixture_unavailable to value`,
        );
      }
    });
    it.each(["short", "reused"])(
      "rejects a %s plural provider secret override",
      async (kind) => {
        const bootstrapSecret = randomBytes(32).toString("hex");
        vi.stubEnv("ADMIN_BOOTSTRAP_HMAC_SECRET", bootstrapSecret);
        vi.stubEnv(
          "BETTER_AUTH_SECRETS",
          "1:" + (kind === "short" ? "short" : bootstrapSecret),
        );
        await request(app.getHttpServer())
          .get("/v1/auth/ok")
          .set("Host", host)
          .expect(503);
      },
    );
    it("sends an opaque single-use verification link and redirects without personal data", async () => {
      await context.truncateFixture(
        sql`truncate auth_users, auth_rate_limits, auth_verifications cascade`,
      );
      await body("sign-up/email")
        .send({
          ...credentials,
          callbackURL: origin + "/sign-in?email=" + credentials.email,
        })
        .expect(200);
      const link = new URL(
        transport.sendMail.mock.calls[0]![0].text.match(/https:\/\/\S+/)![0],
      );
      expect(link.origin + link.pathname + link.search).toBe(
        origin + "/sign-in",
      );
      const token = new URLSearchParams(link.hash.slice(1)).get("verify");
      expect(token).toMatch(/^[a-zA-Z0-9_-]{43}$/);
      await request(app.getHttpServer()).get(link.pathname).set("Host", host);
      expect(
        (await context.db.execute(sql`select email_verified from auth_users`))
          .rows,
      ).toEqual([{ email_verified: false }]);
      await body("sign-in/email").send(credentials).expect(403);
      const visit = () =>
        body("confirm-email").send({
          token: new URLSearchParams(link.hash.slice(1)).get("verify"),
        });
      const outcomes = await Promise.all([visit(), visit()]);
      expect(outcomes.map((r) => r.status).sort()).toEqual([200, 400]);
      expect(outcomes.find((r) => r.status === 200)?.body).toEqual({
        verified: true,
      });
      expect(
        (await context.db.execute(sql`select email_verified from auth_users`))
          .rows,
      ).toEqual([{ email_verified: true }]);
    });
    it("can retry the original link after a failed account update and verifies exactly once", async () => {
      await context.truncateFixture(
        sql`truncate auth_users, auth_rate_limits, auth_verifications cascade`,
      );
      await body("sign-up/email").send(credentials).expect(200);
      const link = new URL(
        transport.sendMail.mock.calls[0]![0].text.match(/https:\/\/\S+/)![0],
      );
      const visit = () =>
        body("confirm-email").send({
          token: new URLSearchParams(link.hash.slice(1)).get("verify"),
        });
      const verified = async () =>
        (await context.db.execute(sql`select email_verified from auth_users`))
          .rows;
      await context.db.execute(
        sql`alter table auth_users add constraint fixture_interrupt_verification check (not email_verified) not valid`,
      );
      try {
        const interrupted = await visit();
        expect(interrupted.status).toBeGreaterThanOrEqual(500);
        expect(await verified()).toEqual([{ email_verified: false }]);
      } finally {
        await context.db.execute(
          sql`alter table auth_users drop constraint fixture_interrupt_verification`,
        );
      }
      const retries = await Promise.all([visit(), visit()]);
      expect(retries.map((r) => r.status).sort()).toEqual([200, 400]);
      expect(await verified()).toEqual([{ email_verified: true }]);
      await visit().expect(400);
    });
    it("rejects expired verification links without verifying the account", async () => {
      await context.truncateFixture(
        sql`truncate auth_users, auth_rate_limits, auth_verifications cascade`,
      );
      await body("sign-up/email").send(credentials).expect(200);
      const link = new URL(
        transport.sendMail.mock.calls[0]![0].text.match(/https:\/\/\S+/)![0],
      );
      await context.db.execute(
        sql`update auth_verifications set expires_at=now()-interval '1 minute'`,
      );
      await body("confirm-email")
        .send({ token: new URLSearchParams(link.hash.slice(1)).get("verify") })
        .expect(400);
      expect(
        (await context.db.execute(sql`select email_verified from auth_users`))
          .rows,
      ).toEqual([{ email_verified: false }]);
    });
    it("completes a password reset without caller redirect, revokes the old session and refuses token reuse", async () => {
      await context.truncateFixture(
        sql`truncate auth_users, auth_rate_limits, auth_verifications cascade`,
      );
      await body("sign-up/email").send(credentials).expect(200);
      await context.db.execute(sql`update auth_users set email_verified=true`);
      const signIn = await body("sign-in/email").send(credentials).expect(200);
      const cookie = signIn
        .get("Set-Cookie")!
        .find((v) => v.includes("session_token="))!
        .split(";")[0]!;
      await body("request-password-reset")
        .send({ email: credentials.email })
        .expect(200);
      const link = new URL(
        transport.sendMail.mock.calls
          .at(-1)![0]
          .text.match(/https:\/\/\S+/)![0],
      );
      expect(link.origin + link.pathname + link.search).toBe(
        origin + "/sign-in",
      );
      const token = new URLSearchParams(link.hash.slice(1)).get("reset");
      expect(token).toBeTruthy();
      const tokenAbsent = async () => {
        const dbKeys = (
          await context.db.execute(
            sql`select identifier as key from auth_verifications union all select key from auth_rate_limits`,
          )
        ).rows;
        expect(JSON.stringify(dbKeys).includes(token!)).toBe(false);
      };
      await tokenAbsent();
      const newPassword = randomBytes(24).toString("hex");
      await body("reset-password").send({ token, newPassword }).expect(200);
      await tokenAbsent();
      await body("reset-password")
        .send({ token, newPassword: credentials.password })
        .expect(400);
      await body("sign-in/email").send(credentials).expect(401);
      await body("sign-in/email")
        .send({ ...credentials, password: newPassword })
        .expect(200);
      const oldSession = await request(app.getHttpServer())
        .get("/v1/auth/get-session")
        .set("Host", host)
        .set("Cookie", cookie)
        .expect(200);
      expect(oldSession.body).toBeNull();
    });
    it("returns the public reset acknowledgement while SMTP remains pending", async () => {
      await context.truncateFixture(
        sql`truncate auth_users,auth_rate_limits,auth_verifications cascade`,
      );
      await body("sign-up/email").send(credentials).expect(200);
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      transport.sendMail.mockImplementationOnce(async () => {
        await pending;
      });
      const absent = await body("request-password-reset")
        .send({ email: "missing@example.invalid" })
        .expect(200);
      try {
        const existing = await body("request-password-reset")
          .send({ email: credentials.email })
          .timeout(2000)
          .expect(200);
        expect(existing.body).toEqual(absent.body);
      } finally {
        release();
      }
    });
    it("acknowledges initial and duplicate registration while verification mail is still pending", async () => {
      await context.truncateFixture(
        sql`truncate auth_users,auth_rate_limits,auth_verifications cascade`,
      );
      let finish!: () => void;
      const pending = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let delivered = false;
      transport.sendMail.mockImplementationOnce(async () => {
        await pending;
        delivered = true;
      });
      try {
        const first = await body("sign-up/email")
          .send(credentials)
          .timeout(2000)
          .expect(200);
        const duplicate = await body("sign-up/email")
          .send(credentials)
          .timeout(2000)
          .expect(200);
        expect(Object.keys(first.body).sort()).toEqual(
          Object.keys(duplicate.body).sort(),
        );
        expect(delivered).toBe(false);
        expect(transport.sendMail).toHaveBeenCalledTimes(1);
      } finally {
        finish();
      }
      await vi.waitFor(() => expect(delivered).toBe(true));
    });
    it("keeps all browser authentication closed until the final reconciled release commits and purges capabilities", async () => {
      await context.truncateFixture(
        sql`truncate auth_users,auth_rate_limits,auth_verifications cascade`,
      );
      const other = { ...credentials, email: "other-restore@example.invalid" };
      await body("sign-up/email").send(credentials).expect(200);
      await body("sign-up/email").send(other).expect(200);
      const verificationMail = transport.sendMail.mock.calls[0]![0];
      const oldConfirmation = new URL(
        verificationMail.text.match(/https:\/\/\S+/)![0],
      ).hash.slice("#verify=".length);
      await context.db.execute(sql`update auth_users set email_verified=true`);
      const signed = await body("sign-in/email").send(credentials).expect(200);
      const cookie = signed
        .get("Set-Cookie")!
        .find((v) => v.includes("session_token="))!
        .split(";")[0]!;
      await body("request-password-reset")
        .send({ email: credentials.email })
        .expect(200);
      const resetMail = transport.sendMail.mock.calls.at(-1)![0];
      const oldToken = new URL(
        resetMail.text.match(/https:\/\/\S+/)![0],
      ).hash.slice("#reset=".length);
      const pendingCapabilities = await context.db
        .select()
        .from(authVerifications);
      const confirmations = pendingCapabilities.filter((entry) =>
        entry.identifier.startsWith("carvd-verify:"),
      );
      expect(confirmations).toHaveLength(2);
      for (const entry of confirmations)
        expect(
          /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(entry.value),
        ).toBe(false);
      vi.stubEnv("AUTH_RESTORE_LOCK", "true");
      const session = () =>
        request(app.getHttpServer())
          .get("/v1/auth/get-session")
          .set("Host", host)
          .set("Cookie", cookie);
      await session().expect(503);
      await context.db.execute(
        sql.raw(
          readFileSync(
            resolve(__dirname, "../../scripts/quarantine-restored-auth.sql"),
            "utf8",
          ),
        ),
      );
      vi.stubEnv("AUTH_RESTORE_LOCK", undefined);
      transport.sendMail.mockClear();
      await context.db.execute(
        sql`delete from auth_restore_quarantines where user_id=(select id from auth_users where email=${other.email})`,
      );
      await session().expect(503);
      for (const [path, payload] of [
        ["request-password-reset", { email: credentials.email }],
        ["send-verification-email", { email: credentials.email }],
        [
          "reset-password",
          { token: oldToken, newPassword: credentials.password },
        ],
        ["confirm-email", { token: oldConfirmation }],
        ["two-factor/enable", { password: credentials.password }],
        [
          "change-password",
          {
            currentPassword: credentials.password,
            newPassword: credentials.password,
          },
        ],
        ["sign-in/email", other],
      ] as const)
        await body(path).set("Cookie", cookie).send(payload).expect(503);
      expect(transport.sendMail).not.toHaveBeenCalled();
      expect(await context.db.select().from(authVerifications)).toHaveLength(0);
      const reconciled = "reconciled-restore@example.invalid";
      await context.db.transaction(async (tx) => {
        await tx.execute(
          sql`update auth_users set email=${reconciled} where email=${credentials.email}`,
        );
        // Simulate outstanding restored challenges encountered during the operator's reconciliation.
        await tx.insert(authVerifications).values(pendingCapabilities);
        await tx.execute(sql`delete from auth_restore_quarantines`);
        await body("request-password-reset")
          .send({ email: credentials.email })
          .expect(503);
        await body("request-password-reset")
          .send({ email: reconciled })
          .expect(503);
        expect(transport.sendMail).not.toHaveBeenCalled();
      });
      expect(await context.db.select().from(authVerifications)).toHaveLength(0);
      expect((await session().expect(200)).body).toBeNull();
      await body("confirm-email").send({ token: oldConfirmation }).expect(400);
      await body("reset-password")
        .send({ token: oldToken, newPassword: credentials.password })
        .expect(400);
      await body("request-password-reset")
        .send({ email: credentials.email })
        .expect(200);
      expect(transport.sendMail).not.toHaveBeenCalled();
      await body("request-password-reset")
        .send({ email: reconciled })
        .expect(200);
      const newMail = transport.sendMail.mock.calls.at(-1)![0];
      expect(newMail.to).toBe(reconciled);
      const newToken = new URL(
        newMail.text.match(/https:\/\/\S+/)![0],
      ).hash.slice("#reset=".length);
      await body("reset-password")
        .send({ token: newToken, newPassword: randomBytes(24).toString("hex") })
        .expect(200);
    });
    it("supports credentialed preflight and actual responses on protected Nest routes only for configured browser origins", async () => {
      const api = request(app.getHttpServer());
      const preflight = await api
        .options("/v1/probe")
        .set("Host", host)
        .set("Origin", origin)
        .set("Access-Control-Request-Method", "POST")
        .set("Access-Control-Request-Headers", "content-type,idempotency-key")
        .expect(204);
      expect(preflight.headers["access-control-allow-origin"]).toBe(origin);
      expect(preflight.headers["access-control-allow-credentials"]).toBe(
        "true",
      );
      expect(
        preflight.headers["access-control-allow-headers"]?.toLowerCase(),
      ).toContain("idempotency-key");
      const actual = await api
        .get("/v1/probe")
        .set("Host", host)
        .set("Origin", origin)
        .expect(401);
      expect(actual.headers["access-control-allow-origin"]).toBe(origin);
      expect(actual.headers.vary).toContain("Origin");
      await context.truncateFixture(
        sql`truncate auth_users,auth_rate_limits cascade`,
      );
      await body("sign-up/email").send(credentials).expect(200);
      await context.db.execute(sql`update auth_users set email_verified=true`);
      const signedIn = await body("sign-in/email")
        .send(credentials)
        .expect(200);
      await context.db.execute(
        sql`insert into app_profiles(user_id,role) values (${signedIn.body.user.id},'admin')`,
      );
      const cookie = signedIn
        .get("Set-Cookie")!
        .find((value) => value.includes("session_token="))!
        .split(";")[0]!;
      const allowed = await api
        .get("/v1/probe")
        .set("Host", host)
        .set("Origin", origin)
        .set("Cookie", cookie)
        .expect(200, { actor: signedIn.body.user.id });
      expect(allowed.headers["access-control-allow-origin"]).toBe(origin);
      expect(allowed.headers["access-control-allow-credentials"]).toBe("true");
      const untrusted = await api
        .get("/v1/probe")
        .set("Host", host)
        .set("Origin", "https://elsewhere.example")
        .expect(403);
      expect(untrusted.headers["access-control-allow-origin"]).toBeUndefined();
      vi.stubEnv("BETTER_AUTH_URL", undefined);
      const plain = await api
        .get("/v1/health")
        .set("Origin", origin)
        .set("Host", host)
        .expect(200);
      expect(plain.headers["access-control-allow-origin"]).toBeUndefined();
    });
    it("bounds both declared and chunked authentication bodies", async () => {
      await body("sign-in/email")
        .send({ data: "x".repeat(40 * 1024) })
        .expect(413);
      const r = body("sign-in/email").set("Content-Type", "application/json");
      r.write('{"data":"' + "x".repeat(40 * 1024));
      r.write('"}');
      await r.expect(413);
    });
    it.each(["preview", "production"])(
      "signs up, verifies and signs in with secure host-only %s cookies",
      async (env) => {
        vi.stubEnv("CARVD_DEPLOYMENT_ENV", env);
        await context.truncateFixture(
          sql`truncate auth_users, auth_rate_limits cascade`,
        );
        await body("sign-up/email")
          .send({ ...credentials, role: "admin", emailVerified: true })
          .expect(200);
        await body("sign-in/email").send(credentials).expect(403);
        const email = transport.sendMail.mock.calls[0]?.[0];
        expect(email?.to).toBe(credentials.email);
        const link = new URL(email!.text.match(/https:\/\/\S+/)![0]);
        expect(link.origin).toBe(origin);
        await body("confirm-email")
          .send({
            token: new URLSearchParams(link.hash.slice(1)).get("verify"),
          })
          .expect(200);
        const signIn = await body("sign-in/email")
          .send(credentials)
          .expect(200);
        const cookies = signIn.get("Set-Cookie")!;
        const cookie = cookies.find((value) =>
          value.includes("session_token="),
        )!;
        expect(cookie).toMatch(/; Secure/i);
        expect(cookie).toMatch(/; HttpOnly/i);
        expect(cookie).toMatch(/; SameSite=Lax/i);
        expect(cookie).not.toMatch(/; Domain=/i);
        const session = () =>
          request(app.getHttpServer())
            .get("/v1/auth/get-session")
            .set("Host", host)
            .set("Cookie", cookie.split(";")[0]!);
        expect((await session()).body.user).toMatchObject({
          role: "customer",
          emailVerified: true,
        });
        await context.db.execute(
          sql`insert into app_profiles (user_id,role) values (${signIn.body.user.id},'admin') on conflict(user_id) do update set role='admin'`,
        );
        expect((await session()).body.user.role).toBe("admin");
        await body("request-password-reset")
          .send({ email: credentials.email })
          .expect(200);
        expect(transport.sendMail.mock.calls.at(-1)?.[0].text).toContain(
          "/sign-in#reset=",
        );
      },
    );
    it("records only successful TOTP on the specific authenticated session, including enrollment and later sign-in", async () => {
      await context.truncateFixture(
        sql`truncate auth_users, auth_rate_limits cascade`,
      );
      await body("sign-up/email").send(credentials).expect(200);
      await context.db.execute(sql`update auth_users set email_verified=true`);
      const signIn = await body("sign-in/email").send(credentials).expect(200);
      function cookie(reply: request.Response, name: string) {
        return reply
          .get("Set-Cookie")!
          .find((value) => value.includes(name + "="))!
          .split(";")[0]!;
      }
      const sessionCookie = cookie(signIn, "session_token");
      const enable = await body("two-factor/enable")
        .set("Cookie", sessionCookie)
        .send({ password: credentials.password })
        .expect(200);
      const base32 = new URL(enable.body.totpURI).searchParams.get("secret")!;
      const bits = [...base32.replace(/=+$/, "")]
        .map((s) =>
          "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
            .indexOf(s)
            .toString(2)
            .padStart(5, "0"),
        )
        .join("");
      const key = Buffer.from(bits.match(/.{8}/g)!.map((s) => parseInt(s, 2)));
      const code = () => {
        const clock = Buffer.alloc(8);
        clock.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
        const mac = createHmac("sha1", key).update(clock).digest();
        return (
          (mac.readUInt32BE(mac[mac.length - 1]! & 15) & 0x7fffffff) %
          1000000
        )
          .toString()
          .padStart(6, "0");
      };
      const proof = () =>
        context.db.execute(
          sql`select id,totp_verified_at from auth_sessions where totp_verified_at is not null`,
        );
      await body("two-factor/verify-totp")
        .set("Cookie", sessionCookie)
        .send({ code: "invalid" })
        .expect(401);
      expect((await proof()).rows).toEqual([]);
      const enroll = await body("two-factor/verify-totp")
        .set("Cookie", sessionCookie)
        .send({ code: code() })
        .expect(200);
      expect((await proof()).rows).toHaveLength(1);
      const enrolledCookie = cookie(enroll, "session_token");
      const first = await request(app.getHttpServer())
        .get("/v1/auth/get-session")
        .set("Host", host)
        .set("Cookie", enrolledCookie)
        .expect(200);
      expect((await proof()).rows[0]?.id).toBe(first.body.session.id);
      await context.db.execute(sql`truncate auth_rate_limits`);
      const challenge = await body("sign-in/email")
        .send(credentials)
        .expect(200);
      const verified = await body("two-factor/verify-totp")
        .set("Cookie", cookie(challenge, "two_factor"))
        .send({ code: code() })
        .expect(200);
      const second = await request(app.getHttpServer())
        .get("/v1/auth/get-session")
        .set("Host", host)
        .set("Cookie", cookie(verified, "session_token"))
        .expect(200);
      expect((await proof()).rows.map((r) => r.id).sort()).toEqual(
        [first.body.session.id, second.body.session.id].sort(),
      );
      // Step up again on the already authenticated session (without issuing a new one).
      await context.db.execute(
        sql`update auth_sessions set totp_verified_at=now()-interval '20 minutes' where id=${second.body.session.id}`,
      );
      await body("two-factor/verify-totp")
        .set("Cookie", cookie(verified, "session_token"))
        .send({ code: code() })
        .expect(200);
      const renewed = await context.db.execute(
        sql`select totp_verified_at > now()-interval '1 minute' as recent from auth_sessions where id=${second.body.session.id}`,
      );
      expect(renewed.rows[0]?.recent).toBe(true);
      const recoveryChallenge = await body("sign-in/email")
        .send(credentials)
        .expect(200);
      await body("two-factor/verify-backup-code")
        .set("Cookie", cookie(recoveryChallenge, "two_factor"))
        .send({ code: enable.body.backupCodes[0] })
        .expect(200);
      expect((await proof()).rows).toHaveLength(2);
    });
    it("enforces a live session, role and TOTP through a guarded Nest controller", async () => {
      await context.truncateFixture(
        sql`truncate auth_users, auth_rate_limits cascade`,
      );
      const read = () =>
        request(app.getHttpServer()).get("/v1/probe").set("Host", host);
      const update = () =>
        request(app.getHttpServer())
          .post("/v1/probe")
          .set("Host", host)
          .set("Origin", origin)
          .send({});
      await read().expect(401);
      await body("sign-up/email").send(credentials).expect(200);
      await context.db.execute(sql`update auth_users set email_verified=true`);
      const signIn = await body("sign-in/email").send(credentials).expect(200);
      const cookie = signIn
        .get("Set-Cookie")!
        .find((c) => c.includes("session_token="))!
        .split(";")[0]!;
      await read().set("Cookie", cookie).expect(403);
      await context.db.execute(
        sql`insert into app_profiles (user_id,role) values (${signIn.body.user.id},'admin') on conflict (user_id) do update set role='admin'`,
      );
      await read()
        .set("Cookie", cookie)
        .expect(200, { actor: signIn.body.user.id });
      await update()
        .set("Cookie", cookie)
        .send({ totpVerifiedAt: new Date() })
        .expect(403);
      await context.db.execute(
        sql`update auth_users set two_factor_enabled=true`,
      );
      await context.db.execute(
        sql`update auth_sessions set totp_verified_at=now()-interval '9 minutes'`,
      );
      await update().set("Cookie", cookie).expect(201);
      await update()
        .set("Origin", "https://other.example")
        .set("Cookie", cookie)
        .expect(403);
      await context.db.execute(
        sql`update auth_sessions set totp_verified_at=now()-interval '10 minutes 1 second'`,
      );
      await update().set("Cookie", cookie).expect(403);
      await context.db.execute(sql`update app_profiles set suspended=true`);
      await read().set("Cookie", cookie).expect(403);
      await body("sign-out").set("Cookie", cookie).send({}).expect(200);
      await read().set("Cookie", cookie).expect(401);
    });
    it("shares sign-in limits with a second API instance", async () => {
      await context.db.execute(sql`truncate auth_rate_limits`);
      for (let i = 0; i < 3; i++)
        await body("sign-in/email")
          .send({ ...credentials, email: "absent@example.invalid" })
          .expect(401);
      await app.close();
      app = await createApp(ApplicationWithProbe);
      await app.init();
      await body("sign-in/email").send(credentials).expect(429);
    });
  },
);
