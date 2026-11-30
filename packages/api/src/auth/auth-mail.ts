import { randomBytes, createHash } from "node:crypto";
import { runWithTransaction } from "@better-auth/core/context";
import { APIError, createAuthMiddleware, verifyEmail } from "better-auth/api";
import nodemailer from "nodemailer";
import type { Configuration, AuthConfiguration } from "../config/configuration";
import type { Database } from "../database/database.provider";
import { authVerifications } from "../database/schema";

const verificationLifetimeSeconds = 3600;
const keyFor = (opaque: string) =>
  "carvd-verify:" + createHash("sha256").update(opaque).digest("hex");

export function identityMail(
  db: Database,
  settings: AuthConfiguration,
  config: Configuration,
) {
  function signInURL(request?: globalThis.Request) {
    const origin = request?.headers.get("origin");
    const website =
      origin && settings.trustedOrigins.includes(origin)
        ? origin
        : settings.baseURL;
    return new URL("/sign-in", website).href;
  }
  async function send(to: string, subject: string, url: string) {
    const { url: transport, from } = config.identityMail;
    await nodemailer
      .createTransport(transport)
      .sendMail({ from, to, subject, text: subject + "\n\n" + url });
  }
  return {
    verificationLifetimeSeconds,
    async sendVerification(
      { user, token }: { user: { email: string }; token: string },
      request?: globalThis.Request,
    ) {
      // The provider JWT contains the address. Keep it server-side and deliver only a random capability.
      const opaque = randomBytes(32).toString("base64url");
      const id = keyFor(opaque);
      await db.insert(authVerifications).values({
        id,
        identifier: id,
        value: JSON.stringify({ token, callbackURL: signInURL(request) }),
        expiresAt: new Date(Date.now() + verificationLifetimeSeconds * 1000),
      });
      const link = new URL("/v1/auth/verify-email", settings.baseURL);
      link.searchParams.set("token", opaque);
      await send(user.email, "Verify your Carvd Studio email", link.href);
    },
    async sendReset(
      { user, url }: { user: { email: string }; url: string },
      request?: globalThis.Request,
    ) {
      const link = new URL(url);
      link.searchParams.set("callbackURL", signInURL(request));
      await send(user.email, "Reset your Carvd Studio password", link.href);
    },
  };
}

// The provider's normal redirect throws. Issue it after the transaction commits,
// so a failed user update restores the handle and a successful click consumes it.
export const verifyOpaqueEmail = createAuthMiddleware(async (ctx) => {
  if (ctx.path !== "/verify-email") return;
  const opaque = ctx.query?.token;
  const invalid = () =>
    new APIError("BAD_REQUEST", {
      code: "INVALID_TOKEN",
      message: "Invalid or expired verification link.",
    });
  if (typeof opaque !== "string" || !/^[a-zA-Z0-9_-]{43}$/.test(opaque))
    throw invalid();
  const redirect = await runWithTransaction(ctx.context.adapter, async () => {
    const record = await ctx.context.internalAdapter.consumeVerificationValue(
      keyFor(opaque),
    );
    if (!record) throw invalid();
    const { token, callbackURL } = JSON.parse(record.value) as {
      token: string;
      callbackURL: string;
    };
    await verifyEmail({
      ...ctx,
      method: "GET",
      query: { token },
      asResponse: false,
    });
    return callbackURL;
  });
  throw ctx.redirect(redirect);
});
