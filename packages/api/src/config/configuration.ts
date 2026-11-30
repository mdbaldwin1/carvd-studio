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

@Injectable()
export class Configuration {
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
