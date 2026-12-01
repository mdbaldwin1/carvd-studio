import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import request from "supertest";
import { vi } from "vitest";
import { createApp } from "../../src/main";
import type { Role } from "../../src/auth/auth";
import { integrationContext } from "../integration/database-helper";

vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail: async () => ({}) }) },
}));

export async function supportSession() {
  const context = await integrationContext();
  const host = "api.carvd.example";
  const origin = "https://www.carvd.example";
  vi.stubEnv("DATABASE_URL", context.databaseUrl);
  vi.stubEnv("CARVD_DEPLOYMENT_ENV", "preview");
  vi.stubEnv("VERCEL_ENV", undefined);
  vi.stubEnv("BETTER_AUTH_URL", "https://" + host);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TRUSTED_ORIGINS", origin);
  vi.stubEnv("AUTH_SMTP_URL", "smtps://mail.example.invalid");
  vi.stubEnv("AUTH_EMAIL_FROM", "accounts@example.invalid");
  const app = await createApp();
  await app.init();
  const api = (method: "get" | "post", path: string, instance = app) => {
    const http = request(instance.getHttpServer());
    return http[method]("/v1/" + path)
      .set("Host", host)
      .set("Origin", origin);
  };
  const credentials = {
    name: "Support fixture",
    email: randomUUID() + "@example.invalid",
    password: randomBytes(24).toString("hex"),
  };
  await context.db.execute(sql`truncate auth_rate_limits`);
  await api("post", "auth/sign-up/email").send(credentials).expect(200);
  await context.db.execute(
    sql`update auth_users set email_verified=true where email=${credentials.email}`,
  );
  const login = await api("post", "auth/sign-in/email")
    .send(credentials)
    .expect(200);
  const cookie = login
    .get("Set-Cookie")!
    .find((value) => value.includes("session_token="))!
    .split(";")[0]!;
  const userId = login.body.user.id as string;
  return {
    app,
    context,
    api,
    userId,
    as: async (
      role: Role,
      options: { suspended?: boolean; recent?: boolean } = {},
    ) => {
      await context.db.execute(
        sql`insert into app_profiles (user_id,role,suspended) values (${userId},${role},${options.suspended ?? false}) on conflict(user_id) do update set role=excluded.role,suspended=excluded.suspended`,
      );
      await context.db.execute(
        sql`update auth_sessions set totp_verified_at=case when ${options.recent ?? true} then now() else now()-interval '11 minutes' end where user_id=${userId}`,
      );
      await context.db.execute(
        sql`update auth_users set two_factor_enabled=true where id=${userId}`,
      );
    },
    signed: (method: "get" | "post", path: string, instance = app) =>
      api(method, path, instance).set("Cookie", cookie),
    close: async () => {
      await app.close();
      await context.close();
      vi.unstubAllEnvs();
    },
  };
}
