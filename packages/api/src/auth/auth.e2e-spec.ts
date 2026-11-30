import {
  Controller,
  Get,
  Module,
  Post,
  Req,
  UseGuards,
  type INestApplication,
} from "@nestjs/common";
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
        const failure = await request(app.getHttpServer())
          .get("/v1/auth/reset-password/" + marker + "?callbackURL=/sign-in")
          .set("Host", host);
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
      expect(link.searchParams.get("token")).toMatch(/^[a-zA-Z0-9_-]{43}$/);
      expect([...link.searchParams.keys()]).toEqual(["token"]);
      const visit = () =>
        request(app.getHttpServer())
          .get(link.pathname + link.search)
          .set("Host", host);
      const outcomes = await Promise.all([visit(), visit()]);
      expect(outcomes.map((r) => r.status).sort()).toEqual([302, 400]);
      expect(outcomes.find((r) => r.status === 302)?.headers.location).toBe(
        origin + "/sign-in",
      );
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
        request(app.getHttpServer())
          .get(link.pathname + link.search)
          .set("Host", host);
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
      expect(retries.map((r) => r.status).sort()).toEqual([302, 400]);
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
      await request(app.getHttpServer())
        .get(link.pathname + link.search)
        .set("Host", host)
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
      const callback = await request(app.getHttpServer())
        .get(link.pathname + link.search)
        .set("Host", host)
        .expect(302);
      const location = new URL(callback.headers.location!);
      expect(location.origin + location.pathname).toBe(origin + "/sign-in");
      const token = location.searchParams.get("token");
      expect(token).toBeTruthy();
      const newPassword = randomBytes(24).toString("hex");
      await body("reset-password").send({ token, newPassword }).expect(200);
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
        expect(link.origin).toBe("https://" + host);
        await request(app.getHttpServer())
          .get(link.pathname + link.search)
          .set("Host", host)
          .expect((r) => expect([200, 302]).toContain(r.status));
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
          "/reset-password/",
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
