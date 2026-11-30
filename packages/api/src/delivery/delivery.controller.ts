import { Controller, Get, Headers, Inject } from "@nestjs/common";
import { authorizeCron } from "../common/cron-authorization";
import { DeliveryService } from "./delivery.service";
@Controller("cron")
export class DeliveryController {
  constructor(
    @Inject(DeliveryService) private readonly delivery: DeliveryService,
  ) {}
  @Get("license-delivery")
  run(@Headers("authorization") value: string | undefined) {
    authorizeCron(value);
    return this.delivery.run();
  }
}
