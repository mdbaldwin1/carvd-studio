import { Inject, Injectable } from "@nestjs/common";
import { createHmac, timingSafeEqual } from "node:crypto";
import { Configuration } from "../config/configuration";

@Injectable()
export class LemonSqueezySignatureService {
  constructor(
    @Inject(Configuration) private readonly configuration: Configuration,
  ) {}
  verify(rawBody: Buffer, signature: string): boolean {
    if (!/^[a-fA-F0-9]{64}$/.test(signature)) return false;
    const expected = createHmac(
      "sha256",
      this.configuration.lemonSqueezyWebhookSecret,
    )
      .update(rawBody)
      .digest();
    return timingSafeEqual(expected, Buffer.from(signature, "hex"));
  }
}
