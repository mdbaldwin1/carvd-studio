import { Module } from "@nestjs/common";
import { AffiliatesModule } from "../affiliates/affiliates.module";
import { AuthModule } from "../auth/auth.module";
import { DatabaseModule } from "../database/database.module";
import { SecurityModule } from "../security/security.module";
import { AdminController } from "./admin.controller";
import {
  AdminService,
  DELIVERY_OUTBOX,
  pendingDeliveryOutbox,
} from "./admin.service";
import { SupportQueries } from "./support-queries";
@Module({
  imports: [AuthModule, DatabaseModule, SecurityModule, AffiliatesModule],
  controllers: [AdminController],
  providers: [
    SupportQueries,
    AdminService,
    { provide: DELIVERY_OUTBOX, useValue: pendingDeliveryOutbox },
  ],
})
export class AdminModule {}
