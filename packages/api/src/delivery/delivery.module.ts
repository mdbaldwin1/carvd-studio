import { Module } from "@nestjs/common";
import { SecurityModule } from "../security/security.module";
import { DatabaseModule } from "../database/database.module";
import { DeliveryController } from "./delivery.controller";
import { DeliveryMail } from "./delivery-mail";
import { DeliveryService } from "./delivery.service";
@Module({
  imports: [DatabaseModule, SecurityModule],
  controllers: [DeliveryController],
  providers: [DeliveryService, DeliveryMail],
  exports: [DeliveryService],
})
export class DeliveryModule {}
