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

@Injectable()
export class Configuration {
  private readonly encryption =
    process.env.FIELD_ENCRYPTION_ACTIVE_VERSION !== undefined ||
    process.env.FIELD_ENCRYPTION_KEY_RING !== undefined
      ? readEncryptionKeyRing()
      : undefined;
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
  get lemonSqueezyWebhookSecret(): string {
    return required("LEMONSQUEEZY_WEBHOOK_SECRET");
  }
  get lemonSqueezyApiKey(): string {
    return required("LEMON_SQUEEZY_API_KEY");
  }
}
