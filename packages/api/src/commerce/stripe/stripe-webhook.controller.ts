import { trustedClientAddress } from "../../common/client-address";
import {
  BadRequestException,
  Get,
  Logger,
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
  private readonly logger = new Logger(StripeWebhookController.name);
  constructor(@Inject(StripeService) private readonly stripe: StripeService) {}
  @Post("checkout/sessions")
  checkout(
    @Body(strictValidationPipe(CheckoutDto)) body: CheckoutDto,
    @Headers("idempotency-key") key: string | undefined,
    @Req() req: Request,
  ) {
    const cookies = (req.headers.cookie ?? "")
      .split(";")
      .map((pair) => pair.trim())
      .filter((pair) => pair.startsWith("carvd_referral="))
      .map((pair) => pair.slice("carvd_referral=".length));
    let cookie = cookies[0];
    if (
      cookies.length > 1 ||
      (cookie !== undefined && !/^[A-Za-z0-9._~-]{1,512}$/.test(cookie))
    ) {
      this.logger.warn("Checkout ignored an unusable referral cookie.");
      cookie = undefined;
    }
    if (cookie && body.referralToken && cookie !== body.referralToken)
      throw new BadRequestException();
    return this.stripe.checkout(
      key,
      cookie ?? body.referralToken,
      trustedClientAddress(req) ?? "unknown",
      cookies.length > 0 && body.referralToken === undefined,
    );
  }
  @Get("checkout/status")
  status(@Headers("idempotency-key") key: string | undefined) {
    return this.stripe.status(key);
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
