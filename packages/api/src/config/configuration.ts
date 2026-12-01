import { isStripeIdentifier } from "../commerce/stripe/stripe-identifier";
import { Injectable } from "@nestjs/common";

export type DeploymentEnvironment =
  | "production"
  | "preview"
  | "development"
  | "test";

export class ConfigurationError extends Error {
  constructor(readonly variable: string) {
    super(`Missing required server configuration: ${variable}`);
    this.name = "ConfigurationError";
  }
}

function required(variable: string): string {
  const value = process.env[variable];
  if (!value || value.trim().length === 0)
    throw new ConfigurationError(variable);
  return value;
}

export function resolveDeploymentEnvironment(
  env: Record<string, string | undefined> = process.env,
): DeploymentEnvironment {
  const explicit = env.CARVD_DEPLOYMENT_ENV;
  const vercel = env.VERCEL_ENV;
  if (
    explicit !== undefined &&
    !["production", "preview", "development", "test"].includes(explicit)
  )
    throw new ConfigurationError("CARVD_DEPLOYMENT_ENV");
  if (
    vercel !== undefined &&
    !["production", "preview", "development"].includes(vercel)
  )
    throw new ConfigurationError("VERCEL_ENV");
  if (explicit !== undefined && vercel !== undefined && explicit !== vercel)
    throw new ConfigurationError("CARVD_DEPLOYMENT_ENV");
  const deployment = explicit ?? vercel;
  if (deployment === undefined)
    throw new ConfigurationError("CARVD_DEPLOYMENT_ENV");
  return deployment as DeploymentEnvironment;
}

interface EncryptionKeyRing {
  activeVersion: string;
  keys: ReadonlyMap<string, Buffer>;
}
function readEncryptionKeyRing(): EncryptionKeyRing {
  const activeVersion = required("FIELD_ENCRYPTION_ACTIVE_VERSION");
  const serialized = required("FIELD_ENCRYPTION_KEY_RING");
  // An array retains duplicate version labels so a bad rotation fails explicitly.
  const invalid = () => new ConfigurationError("FIELD_ENCRYPTION_KEY_RING");
  let entries: unknown;
  try {
    entries = JSON.parse(serialized);
  } catch {
    throw invalid();
  }
  if (!Array.isArray(entries)) throw invalid();
  const keys = new Map<string, Buffer>();
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2) throw invalid();
    const [version, encoded] = entry;
    if (
      typeof version !== "string" ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(version) ||
      keys.has(version) ||
      typeof encoded !== "string"
    )
      throw invalid();
    const key = Buffer.from(encoded, "base64");
    if (key.length !== 32 || key.toString("base64") !== encoded)
      throw invalid();
    keys.set(version, key);
  }
  if (!keys.has(activeVersion))
    throw new ConfigurationError("FIELD_ENCRYPTION_ACTIVE_VERSION");
  return { activeVersion, keys };
}

export interface AuthConfiguration {
  secret: string;
  baseURL: string;
  trustedOrigins: string[];
  allowedHosts: string[];
  secureCookies: boolean;
}

function exactOrigin(value: string, variable: string, hosted: boolean): string {
  try {
    const url = new URL(value);
    if (
      url.origin === value &&
      !value.includes("*") &&
      (url.protocol === "https:" ||
        (!hosted &&
          url.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    )
      return url.origin;
  } catch {
    /* Report the variable only. */
  }
  throw new ConfigurationError(variable);
}

// The library's plural environment setting overrides a supplied singular key.
// Both identity and bootstrap validate the same deployment contract.
function rejectAuthSecretOverride() {
  if (process.env.BETTER_AUTH_SECRETS !== undefined)
    throw new ConfigurationError("BETTER_AUTH_SECRETS");
}

@Injectable()
export class Configuration {
  private readonly encryption =
    process.env.FIELD_ENCRYPTION_ACTIVE_VERSION !== undefined ||
    process.env.FIELD_ENCRYPTION_KEY_RING !== undefined
      ? readEncryptionKeyRing()
      : undefined;
  get authBoundary(): Omit<AuthConfiguration, "secret"> {
    const deployment = this.deploymentEnvironment;
    const hosted = deployment === "production" || deployment === "preview";
    const baseURL = exactOrigin(
      required("BETTER_AUTH_URL"),
      "BETTER_AUTH_URL",
      hosted,
    );
    const trustedOrigins = new Set([baseURL]);
    for (const entry of process.env.BETTER_AUTH_TRUSTED_ORIGINS?.split(",") ??
      []) {
      trustedOrigins.add(
        exactOrigin(entry.trim(), "BETTER_AUTH_TRUSTED_ORIGINS", hosted),
      );
    }
    // A same-origin website rewrite may forward the API deployment's Host.
    const allowedHosts = new Set([new URL(baseURL).host]);
    for (const entry of process.env.AUTH_ALLOWED_HOSTS?.split(",") ?? []) {
      const host = entry.trim();
      if (
        new URL(exactOrigin("https://" + host, "AUTH_ALLOWED_HOSTS", true))
          .host !== host
      )
        throw new ConfigurationError("AUTH_ALLOWED_HOSTS");
      allowedHosts.add(host);
    }
    return {
      baseURL,
      trustedOrigins: [...trustedOrigins],
      allowedHosts: [...allowedHosts],
      secureCookies: baseURL.startsWith("https:"),
    };
  }
  get auth(): AuthConfiguration {
    rejectAuthSecretOverride();
    const secret = required("BETTER_AUTH_SECRET");
    if (
      Buffer.byteLength(secret) < 32 ||
      [
        process.env.ADMIN_BOOTSTRAP_HMAC_SECRET,
        process.env.LICENSE_KEY_HMAC_PEPPER,
        process.env.DEVICE_ID_HMAC_PEPPER,
      ].includes(secret)
    )
      throw new ConfigurationError("BETTER_AUTH_SECRET");
    return { ...this.authBoundary, secret };
  }
  get identityMail() {
    const url = required("AUTH_SMTP_URL");
    try {
      if (new URL(url).protocol !== "smtps:") throw new Error();
    } catch {
      throw new ConfigurationError("AUTH_SMTP_URL");
    }
    return { url, from: required("AUTH_EMAIL_FROM") };
  }
  get adminBootstrap() {
    rejectAuthSecretOverride();
    const secret = required("ADMIN_BOOTSTRAP_HMAC_SECRET");
    if (
      Buffer.byteLength(secret) < 32 ||
      [
        process.env.LICENSE_KEY_HMAC_PEPPER,
        process.env.BETTER_AUTH_SECRET,
        process.env.DEVICE_ID_HMAC_PEPPER,
      ].includes(secret)
    )
      throw new ConfigurationError("ADMIN_BOOTSTRAP_HMAC_SECRET");
    return { secret, expected: required("ADMIN_BOOTSTRAP_EMAIL_HMAC") };
  }
  get fieldEncryption(): EncryptionKeyRing {
    if (!this.encryption)
      throw new ConfigurationError("FIELD_ENCRYPTION_KEY_RING");
    return this.encryption;
  }
  get deploymentEnvironment(): DeploymentEnvironment {
    return resolveDeploymentEnvironment();
  }
  get databaseUrl(): string {
    return required("DATABASE_URL");
  }
  get licenseKeyHmacPepper(): string {
    return required("LICENSE_KEY_HMAC_PEPPER");
  }
  get deviceIdHmacPepper(): string {
    return required("DEVICE_ID_HMAC_PEPPER");
  }
  get signingKeyId(): string {
    return required("LICENSE_SIGNING_KEY_ID");
  }
  get signingPrivateKey(): string {
    return required("LICENSE_SIGNING_PRIVATE_KEY");
  }
  get stripeWebhookSecret() {
    return required("STRIPE_WEBHOOK_SECRET");
  }
  get stripeApiKey() {
    const key = required("STRIPE_SECRET_KEY");
    const mode = this.deploymentEnvironment === "production" ? "live" : "test";
    if (
      !key.startsWith("sk_" + mode + "_") &&
      !key.startsWith("rk_" + mode + "_")
    )
      throw new ConfigurationError("STRIPE_SECRET_KEY");
    return key;
  }
  get stripeOffering() {
    const price = required("STRIPE_DESKTOP_PRICE_ID");
    const product = required("STRIPE_DESKTOP_PRODUCT_ID");
    if (!isStripeIdentifier(price))
      throw new ConfigurationError("STRIPE_DESKTOP_PRICE_ID");
    if (!isStripeIdentifier(product))
      throw new ConfigurationError("STRIPE_DESKTOP_PRODUCT_ID");
    const amount = required("STRIPE_DESKTOP_UNIT_AMOUNT");
    const currency = required("STRIPE_DESKTOP_CURRENCY");
    if (!/^[1-9][0-9]{0,9}$/.test(amount) || Number(amount) > 2147483647)
      throw new ConfigurationError("STRIPE_DESKTOP_UNIT_AMOUNT");
    if (!/^[a-z]{3}$/.test(currency))
      throw new ConfigurationError("STRIPE_DESKTOP_CURRENCY");
    return {
      price,
      product,
      unitAmount: Number(amount),
      currency,
      origin: exactOrigin(
        required("STRIPE_CHECKOUT_SITE_ORIGIN"),
        "STRIPE_CHECKOUT_SITE_ORIGIN",
        this.deploymentEnvironment === "production" ||
          this.deploymentEnvironment === "preview",
      ),
    };
  }
  get lemonSqueezyWebhookSecret(): string {
    return required("LEMONSQUEEZY_WEBHOOK_SECRET");
  }
  get lemonSqueezyApiKey(): string {
    return required("LEMON_SQUEEZY_API_KEY");
  }
}
