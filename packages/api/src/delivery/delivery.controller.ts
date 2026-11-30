import {
  Controller,
  Get,
  Headers,
  Inject,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { createHash, timingSafeEqual } from "node:crypto";
import { DeliveryService } from "./delivery.service";
const digest = (value: string) => createHash("sha256").update(value).digest();
@Controller("cron")
export class DeliveryController {
  constructor(
    @Inject(DeliveryService) private readonly delivery: DeliveryService,
  ) {}
  @Get("license-delivery")
  run(@Headers("authorization") value: string | undefined) {
    const secret = process.env.CRON_SECRET;
    if (
      !secret ||
      !/^[\x21-\x7e]{32,256}$/.test(secret) ||
      [
        process.env.STRIPE_SECRET_KEY,
        process.env.STRIPE_WEBHOOK_SECRET,
        process.env.BETTER_AUTH_SECRET,
        process.env.ADMIN_BOOTSTRAP_HMAC_SECRET,
        process.env.LICENSE_KEY_HMAC_PEPPER,
        process.env.DEVICE_ID_HMAC_PEPPER,
        process.env.LEMONSQUEEZY_WEBHOOK_SECRET,
      ].includes(secret)
    )
      throw new ServiceUnavailableException();
    if (!value || !timingSafeEqual(digest(value), digest("Bearer " + secret)))
      throw new UnauthorizedException();
    return this.delivery.run();
  }
}
