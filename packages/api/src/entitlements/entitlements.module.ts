import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module";
import { EntitlementsService } from "./entitlements.service";

@Module({
  imports: [DatabaseModule],
  providers: [EntitlementsService],
  exports: [EntitlementsService],
})
export class EntitlementsModule {}
