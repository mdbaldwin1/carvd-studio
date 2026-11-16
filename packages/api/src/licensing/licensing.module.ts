import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module";
import { SecurityModule } from "../security/security.module";
import { LicensingController } from "./licensing.controller";
import { LicensingService } from "./licensing.service";

@Module({
  imports: [DatabaseModule, SecurityModule],
  controllers: [LicensingController],
  providers: [LicensingService],
  exports: [LicensingService],
})
export class LicensingModule {}
