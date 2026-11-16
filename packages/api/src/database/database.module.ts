import { Global, Module } from "@nestjs/common";
import { SecurityModule } from "../security/security.module";
import { databaseProvider } from "./database.provider";
import { LicenseRepository } from "./license.repository";
import { CommerceRepository } from "./commerce.repository";

@Global()
@Module({
  imports: [SecurityModule],
  providers: [databaseProvider, LicenseRepository, CommerceRepository],
  exports: [LicenseRepository, CommerceRepository],
})
export class DatabaseModule {}
