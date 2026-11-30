import { trustedClientAddress } from "../../common/client-address";
import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Post,
  Req,
  type RawBodyRequest,
} from "@nestjs/common";
import type { Request } from "express";
import { Equals, Matches, ValidateIf } from "class-validator";
import { strictValidationPipe } from "../../common/validation";
import { desktopOffering, StripeService } from "./stripe.service";
class CheckoutDto {
  @Equals(desktopOffering) offering!: string;
  @ValidateIf((_obj, value: unknown) => value !== undefined)
  @Matches(/^[A-Za-z0-9._~-]{1,512}$/)
  referralToken?: string;
}
@Controller()
export class StripeWebhookController {
  constructor(@Inject(StripeService) private readonly stripe: StripeService) {}
  @Post("checkout/sessions")
  checkout(
    @Body(strictValidationPipe(CheckoutDto)) body: CheckoutDto,
    @Headers("idempotency-key") key: string | undefined,
    @Req() req: Request,
  ) {
    return this.stripe.checkout(
      key,
      body.referralToken,
      trustedClientAddress(req) ?? "unknown",
    );
  }
  @Post("webhooks/stripe")
  @HttpCode(200)
  async receive(
    @Req() req: RawBodyRequest<Request>,
    @Headers("stripe-signature") signature: string | undefined,
  ) {
    await this.stripe.receive(req.rawBody, signature);
    return { received: true };
  }
}
