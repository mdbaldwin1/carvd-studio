import { Module } from "@nestjs/common";
import { HealthModule } from "./health/health.module";
import { LicensingModule } from "./licensing/licensing.module";
import { EntitlementsModule } from "./entitlements/entitlements.module";
import { CommerceModule } from "./commerce/commerce.module";
import { DatabaseModule } from "./database/database.module";
import { SecurityModule } from "./security/security.module";

@Module({
  imports: [
    HealthModule,
    LicensingModule,
    EntitlementsModule,
    CommerceModule,
    DatabaseModule,
    SecurityModule,
  ],
})
export class AppModule {}
