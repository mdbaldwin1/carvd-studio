import { DeliveryModule } from "../delivery/delivery.module";
import { DeliveryService } from "../delivery/delivery.service";
import { Module } from "@nestjs/common";
import { AffiliatesModule } from "../affiliates/affiliates.module";
import { AuthModule } from "../auth/auth.module";
import { DatabaseModule } from "../database/database.module";
import { SecurityModule } from "../security/security.module";
import { AdminController } from "./admin.controller";
import { AdminService, DELIVERY_OUTBOX } from "./admin.service";
import { SupportQueries } from "./support-queries";
@Module({
  imports: [
    DeliveryModule,
    AuthModule,
    DatabaseModule,
    SecurityModule,
    AffiliatesModule,
  ],
  controllers: [AdminController],
  providers: [
    SupportQueries,
    AdminService,
    { provide: DELIVERY_OUTBOX, useExisting: DeliveryService },
  ],
})
export class AdminModule {}
