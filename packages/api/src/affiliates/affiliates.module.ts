import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { AffiliateRepository } from "../database/affiliate.repository";
import { Configuration } from "../config/configuration";
import {
  AffiliateAdminController,
  AffiliateReconciliationController,
  ReferralController,
} from "./program.controller";
import { AffiliatesController } from "./affiliates.controller";
import { AFFILIATE_PROGRAM, AffiliatesService } from "./affiliates.service";
@Module({
  imports: [AuthModule],
  providers: [
    Configuration,
    AffiliateRepository,
    AffiliatesService,
    { provide: AFFILIATE_PROGRAM, useExisting: AffiliateRepository },
  ],
  controllers: [
    AffiliatesController,
    AffiliateAdminController,
    AffiliateReconciliationController,
    ReferralController,
  ],
  exports: [AFFILIATE_PROGRAM, AffiliateRepository],
})
export class AffiliatesModule {}
