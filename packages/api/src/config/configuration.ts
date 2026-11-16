import { Injectable } from "@nestjs/common";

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

@Injectable()
export class Configuration {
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
