import { URLSearchParams } from "node:url";
import { randomBytes, createHash } from "node:crypto";
import { runWithTransaction } from "@better-auth/core/context";
import { APIError, createAuthEndpoint, verifyEmail } from "better-auth/api";
import { waitUntil } from "@vercel/functions";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { Logger } from "@nestjs/common";
import { z } from "zod";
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
      .createTransport({
        url: transport,
        connectionTimeout: 8000,
        greetingTimeout: 8000,
        socketTimeout: 15000,
      })
      .sendMail({ from, to, subject, text: subject + "\n\n" + url });
  }
  function deliver(to: string, subject: string, link: URL) {
    // The capability stays in memory for this invocation's bounded SMTP handoff.
    waitUntil(
      send(to, subject, link.href).catch(() => {
        Logger.warn("Account mail delivery failed.", "IdentityMail");
      }),
    );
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
        value: await symmetricEncrypt({ key: settings.secret, data: token }),
        expiresAt: new Date(Date.now() + verificationLifetimeSeconds * 1000),
      });
      const link = new URL(signInURL(request));
      link.hash = new URLSearchParams({ verify: opaque }).toString();
      deliver(user.email, "Verify your Carvd Studio email", link);
    },
    async sendReset(
      { user, token }: { user: { email: string }; token: string },
      request?: globalThis.Request,
    ) {
      const link = new URL(signInURL(request));
      link.hash = new URLSearchParams({ reset: token }).toString();
      deliver(user.email, "Reset your Carvd Studio password", link);
    },
  };
}

export const confirmationPlugin = {
  id: "carvd-email-confirmation",
  endpoints: {
    confirmEmail: createAuthEndpoint(
      "/confirm-email",
      {
        method: "POST",
        body: z.object({ token: z.string().regex(/^[a-zA-Z0-9_-]{43}$/) }),
      },
      async (ctx) => {
        await runWithTransaction(ctx.context.adapter, async () => {
          const record =
            await ctx.context.internalAdapter.consumeVerificationValue(
              keyFor(ctx.body.token),
            );
          if (!record)
            throw new APIError("BAD_REQUEST", {
              code: "INVALID_TOKEN",
              message: "Invalid or expired verification link.",
            });
          const token = await symmetricDecrypt({
            key: ctx.context.secret,
            data: record.value,
          });
          await verifyEmail({
            context: ctx.context,
            headers: ctx.headers,
            request: ctx.request,
            method: "GET",
            query: { token },
            asResponse: false,
          });
        });
        return ctx.json({ verified: true });
      },
    ),
  },
};
