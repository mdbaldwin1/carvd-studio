import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { AffiliatesController } from "./affiliates.controller";
import {
  AFFILIATE_PROGRAM,
  AffiliatesService,
  pendingAffiliateProgram,
} from "./affiliates.service";
@Module({
  imports: [AuthModule],
  providers: [
    AffiliatesService,
    { provide: AFFILIATE_PROGRAM, useValue: pendingAffiliateProgram },
  ],
  controllers: [AffiliatesController],
  exports: [AFFILIATE_PROGRAM],
})
export class AffiliatesModule {}
