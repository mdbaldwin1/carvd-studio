import { Global, Module } from "@nestjs/common";
import { SecurityModule } from "../security/security.module";
import { LicenseKeyGenerator } from "../licensing/license-key-generator";
import { AuditService } from "../admin/audit.service";
import { AdminRepository } from "./admin.repository";
import { databaseProvider } from "./database.provider";
import { RecoveryRepository } from "./recovery.repository";
import { LicenseRepository } from "./license.repository";
import { CommerceRepository } from "./commerce.repository";

@Global()
@Module({
  imports: [SecurityModule],
  providers: [
    databaseProvider,
    LicenseKeyGenerator,
    AuditService,
    AdminRepository,
    LicenseRepository,
    CommerceRepository,
    RecoveryRepository,
  ],
  exports: [
    databaseProvider,
    AdminRepository,
    LicenseRepository,
    CommerceRepository,
    RecoveryRepository,
  ],
})
export class DatabaseModule {}
