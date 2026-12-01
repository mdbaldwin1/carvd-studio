import {
  BadRequestException,
  Controller,
  HttpCode,
  Inject,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
  type RawBodyRequest,
} from "@nestjs/common";
import type { Request } from "express";
import { CommerceRepository } from "../database/commerce.repository";
import { ImportConflictError } from "../database/contracts";
import { LemonSqueezyBridgeService } from "./lemonsqueezy-bridge.service";
import { LemonSqueezySignatureService } from "./lemonsqueezy-signature.service";

@Controller("webhooks/lemonsqueezy")
export class LemonSqueezyWebhookController {
  constructor(
    @Inject(LemonSqueezySignatureService)
    private readonly signatures: LemonSqueezySignatureService,
    @Inject(LemonSqueezyBridgeService)
    private readonly bridge: LemonSqueezyBridgeService,
    @Inject(CommerceRepository) private readonly repository: CommerceRepository,
  ) {}
  @Post()
  @HttpCode(200)
  async receive(
    @Req() request: RawBodyRequest<Request>,
  ): Promise<{ received: true }> {
    const raw = request.rawBody;
    if (!Buffer.isBuffer(raw) || raw.length === 0)
      throw new BadRequestException();
    const signature = request.headers["x-signature"];
    if (
      typeof signature !== "string" ||
      !this.signatures.verify(raw, signature)
    )
      throw new UnauthorizedException();
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString("utf8"));
    } catch {
      throw new BadRequestException();
    }
    const event = await this.bridge.translate(request.headers, payload);
    if (event) {
      try {
        await this.repository.applyProviderEvent(event);
      } catch (error) {
        if (error instanceof ImportConflictError)
          throw new BadRequestException();
        throw new ServiceUnavailableException();
      }
    }
    return { received: true };
  }
}
