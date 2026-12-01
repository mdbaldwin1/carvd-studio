import {
  ForbiddenException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import { betterAuth } from "better-auth/minimal";
import { createAuthMiddleware, isAPIError } from "better-auth/api";
import { customSession } from "better-auth/plugins/custom-session";
import { twoFactor } from "better-auth/plugins/two-factor";
import { fromNodeHeaders } from "better-auth/node";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { and, eq, sql } from "drizzle-orm";
import { trustedClientAddress } from "../common/client-address";
import { identityMail, confirmationPlugin } from "./auth-mail";
import getRawBody from "raw-body";
import type { NextFunction, Request, Response } from "express";
import {
  Configuration,
  ConfigurationError,
  type AuthConfiguration,
} from "../config/configuration";
import {
  DRIZZLE_DATABASE,
  type DatabaseAccess,
  type Database,
} from "../database/database.provider";
import {
  authAccounts,
  authSessions,
  authUsers,
  authVerifications,
  authTwoFactors,
  authRateLimits,
  authRestoreQuarantines,
  appProfiles,
} from "../database/schema";

export type Role = typeof appProfiles.$inferSelect.role;
export interface Principal {
  userId: string;
  sessionId: string;
  role: Role;
  suspended: boolean;
  emailVerified: boolean;
  totpVerifiedAt: Date | null;
}
export interface AuthenticatedRequest extends Request {
  auth: Principal;
}

function createIdentity(
  db: Database,
  settings: AuthConfiguration,
  config: Configuration,
) {
  const mail = identityMail(db, settings, config);
  return betterAuth({
    appName: "Carvd Studio",
    basePath: "/v1/auth",
    baseURL: settings.baseURL,
    secret: settings.secret,
    trustedOrigins: settings.trustedOrigins,
    database: drizzleAdapter(db, {
      provider: "pg",
      transaction: true,
      schema: {
        user: authUsers,
        session: authSessions,
        account: authAccounts,
        verification: authVerifications,
        twoFactor: authTwoFactors,
        rateLimit: authRateLimits,
      },
    }),
    // Adapter and SMTP diagnostics can contain credentials, addresses and bound values.
    logger: { disabled: true },
    onAPIError: { throw: true },
    telemetry: { enabled: false },
    rateLimit: { enabled: true, storage: "database" },
    disabledPaths: ["/verify-email"],
    verification: {
      storeIdentifier: {
        default: "plain",
        overrides: { "reset-password:": "hashed" },
      },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: mail.sendReset,
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      expiresIn: mail.verificationLifetimeSeconds,
      sendVerificationEmail: mail.sendVerification,
    },
    session: { cookieCache: { enabled: false } },
    advanced: {
      useSecureCookies: settings.secureCookies,
      cookiePrefix: "carvd",
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        secure: settings.secureCookies,
        path: "/",
      },
      crossSubDomainCookies: { enabled: false },
      trustedProxyHeaders: false,
      ipAddress: { ipAddressHeaders: ["x-carvd-client-ip"] },
    },
    plugins: [
      confirmationPlugin,
      twoFactor({ issuer: "Carvd Studio" }),
      customSession(async ({ session, user }) => {
        const [row] = await db
          .select({
            role: appProfiles.role,
            suspended: appProfiles.suspended,
            totpVerifiedAt: authSessions.totpVerifiedAt,
            enabled: authUsers.twoFactorEnabled,
          })
          .from(authSessions)
          .innerJoin(authUsers, eq(authUsers.id, authSessions.userId))
          .leftJoin(appProfiles, eq(appProfiles.userId, authUsers.id))
          .where(
            and(eq(authSessions.id, session.id), eq(authUsers.id, user.id)),
          );
        if (!row) throw new UnauthorizedException();
        return {
          user: {
            ...user,
            role: row.role ?? "customer",
            suspended: row.suspended ?? false,
          },
          session: {
            ...session,
            totpVerifiedAt: row.enabled ? row.totpVerifiedAt : null,
          },
        };
      }),
    ],
    hooks: {
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/two-factor/verify-totp") return;
        const result = ctx.context.returned;
        if (
          !result ||
          isAPIError(result) ||
          typeof result !== "object" ||
          !("token" in result) ||
          typeof result.token !== "string"
        )
          return;
        // Enrollment rotates the session. Ordinary step-up returns the existing
        // session token, while challenge completion issues a new session cookie.
        const token = ctx.context.newSession?.session.token ?? result.token;
        await db
          .update(authSessions)
          .set({ totpVerifiedAt: sql`clock_timestamp()` })
          .where(eq(authSessions.token, token));
      }),
    },
  });
}

@Injectable()
export class AuthService {
  private identity?: ReturnType<typeof createIdentity>;
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly database: DatabaseAccess,
    @Inject(Configuration) private readonly configuration: Configuration,
  ) {}
  private settingsFor(req: Request) {
    if (process.env.AUTH_RESTORE_LOCK === "true")
      throw new ServiceUnavailableException();
    let settings: AuthConfiguration;
    try {
      settings = this.configuration.auth;
    } catch (error) {
      if (error instanceof ConfigurationError)
        throw new ServiceUnavailableException();
      throw error;
    }
    const origin = req.headers.origin;
    if (
      !settings.allowedHosts.includes(req.headers.host?.toLowerCase() ?? "") ||
      (origin !== undefined && !settings.trustedOrigins.includes(origin)) ||
      (!["GET", "HEAD"].includes(req.method) && !origin)
    )
      throw new ForbiddenException();
    return settings;
  }
  private async getIdentity(settings: AuthConfiguration) {
    const db = this.database.get();
    // A restore starts with browser ingress closed. Reopening requires every
    // held identity's reconciliation transaction (including its purge) to commit.
    const held = await db
      .select({ id: authRestoreQuarantines.userId })
      .from(authRestoreQuarantines)
      .limit(1);
    if (held.length) throw new ServiceUnavailableException();
    return (this.identity ??= createIdentity(db, settings, this.configuration));
  }
  private headers(req: Request) {
    const headers = fromNodeHeaders(req.headers);
    const ip = trustedClientAddress(req);
    // Better Auth reads this server-assigned header for both rate limiting and session metadata.
    headers.delete("x-carvd-client-ip");
    if (ip) headers.set("x-carvd-client-ip", ip);
    return headers;
  }
  async principal(req: Request): Promise<Principal | null> {
    const auth = await this.getIdentity(this.settingsFor(req));
    const data = await auth.api.getSession({
      headers: this.headers(req),
      query: { disableCookieCache: true, disableRefresh: true },
    });
    if (!data) return null;
    const { user, session } = data;
    return {
      userId: user.id,
      sessionId: session.id,
      role: user.role,
      suspended: user.suspended,
      emailVerified: user.emailVerified,
      totpVerifiedAt: session.totpVerifiedAt,
    };
  }
  cors(req: Request, res: Response, next: NextFunction) {
    res.vary("Origin");
    const origin = req.headers.origin;
    if (!origin) return next();
    let boundary: Configuration["authBoundary"];
    try {
      boundary = this.configuration.authBoundary;
    } catch (error) {
      // Licensing clients keep working independently of web sign-in configuration.
      if (error instanceof ConfigurationError) return next();
      throw error;
    }
    if (
      !boundary.trustedOrigins.includes(origin) ||
      !boundary.allowedHosts.includes(req.headers.host?.toLowerCase() ?? "")
    ) {
      if (req.method === "OPTIONS") throw new ForbiddenException();
      return next();
    }
    res
      .set("Access-Control-Allow-Origin", origin)
      .set("Access-Control-Allow-Credentials", "true");
    if (req.method !== "OPTIONS") return next();
    res
      .set(
        "Access-Control-Allow-Methods",
        "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
      )
      .set(
        "Access-Control-Allow-Headers",
        "Content-Type, Idempotency-Key, X-Request-ID",
      )
      .status(204)
      .end();
  }
  async handle(req: Request, res: Response) {
    res.set("Cache-Control", "no-store").set("Referrer-Policy", "no-referrer");
    const settings = this.settingsFor(req);
    // Retired capability-bearing routes must not reach the provider or its path-keyed limiter.
    if (
      /^\/v1\/auth\/(?:verify-email(?:\/|$)|reset-password\/[^/])/i.test(
        req.path,
      ) ||
      (req.path.replace(/\/$/, "") === "/v1/auth/reset-password" &&
        req.query.token !== undefined)
    )
      throw new ForbiddenException();
    const headers = this.headers(req);
    let body: Uint8Array<ArrayBuffer> | undefined;
    if (req.method !== "GET" && req.method !== "HEAD") {
      if (
        req.headers["content-encoding"] &&
        req.headers["content-encoding"] !== "identity"
      )
        throw new UnsupportedMediaTypeException();
      body = Uint8Array.from(
        await getRawBody(req, {
          length: req.headers["content-length"],
          limit: 16 * 1024,
        }),
      );
    }
    const auth = await this.getIdentity(settings);
    const response = await auth.handler(
      new globalThis.Request(settings.baseURL + req.originalUrl, {
        method: req.method,
        headers,
        body,
      }),
    );
    // Provider exceptions can contain adapter details. Keep them out of HTTP
    // and logs while preserving Better Auth's public client error contracts.
    if (response.status >= 500) throw new ServiceUnavailableException();
    for (const [name, value] of response.headers)
      if (name !== "set-cookie" && name !== "cache-control")
        res.set(name, value);
    const cookies = response.headers.getSetCookie();
    if (cookies.length) res.set("Set-Cookie", cookies);
    res.status(response.status).end(Buffer.from(await response.arrayBuffer()));
  }
}
