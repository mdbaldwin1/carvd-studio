import { setTimeout as delay } from "node:timers/promises";
import type { CommerceLicenseSnapshot } from "../database/contracts";

export interface LemonSqueezyAdminClient {
  mappings: CommerceLicenseSnapshot["mappings"];
  testMode: boolean;
  get(path: string): Promise<unknown>;
}

export function sourceUrl(path: string): URL {
  const url = new URL(path, "https://api.lemonsqueezy.com");
  if (
    url.origin !== "https://api.lemonsqueezy.com" ||
    url.username ||
    url.password ||
    url.hash ||
    !/^\/v1\/(?:license-keys|license-key-instances|orders|order-items|customers)(?:\/[1-9]\d*)?$/.test(
      url.pathname,
    )
  )
    throw new Error("lemonsqueezy_source_invalid");
  return url;
}

export class HttpLemonSqueezyAdminClient implements LemonSqueezyAdminClient {
  constructor(
    private key: string,
    public mappings: CommerceLicenseSnapshot["mappings"],
    public testMode: boolean,
    private fetcher: typeof globalThis.fetch = globalThis.fetch,
    private pause: (ms: number) => Promise<void> = delay,
  ) {}
  async get(path: string): Promise<unknown> {
    const url = sourceUrl(path);
    for (let attempt = 0; attempt < 3; attempt++) {
      let response: Awaited<ReturnType<typeof globalThis.fetch>>;
      try {
        response = await this.fetcher(url, {
          method: "GET",
          headers: {
            Accept: "application/vnd.api+json",
            Authorization: `Bearer ${this.key}`,
          },
          redirect: "error",
          signal: globalThis.AbortSignal.timeout(30_000),
        });
      } catch (error) {
        if (
          attempt < 2 &&
          ((error instanceof TypeError &&
            error.cause instanceof Error &&
            "code" in error.cause &&
            [
              "ECONNRESET",
              "ECONNREFUSED",
              "EAI_AGAIN",
              "ETIMEDOUT",
              "UND_ERR_CONNECT_TIMEOUT",
              "UND_ERR_HEADERS_TIMEOUT",
              "UND_ERR_SOCKET",
            ].includes(String(error.cause.code))) ||
            (error instanceof Error && error.name === "TimeoutError"))
        ) {
          await this.pause(250 * 2 ** attempt);
          continue;
        }
        throw new Error("lemonsqueezy_request_failed");
      }
      if (response.ok) {
        try {
          return await response.json();
        } catch {
          throw new Error("lemonsqueezy_source_invalid");
        }
      }
      await response.body?.cancel();
      if (attempt < 2 && [429, 500, 502, 503, 504].includes(response.status)) {
        await this.pause(250 * 2 ** attempt);
        continue;
      }
      throw new Error("lemonsqueezy_request_failed");
    }
    throw new Error("lemonsqueezy_request_failed");
  }
}
