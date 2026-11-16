import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module";
import { LegacyImportService } from "./legacy-import.service";

@Module({
  imports: [DatabaseModule],
  providers: [LegacyImportService],
  exports: [LegacyImportService],
})
export class CommerceModule {}
