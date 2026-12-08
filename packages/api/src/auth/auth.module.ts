import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module";
import { SecurityModule } from "../security/security.module";
import { AuthService } from "./auth";
import { AuthGuard } from "./auth.guard";
import { RecentAdminAuthGuard } from "./recent-auth.guard";

@Module({
  imports: [DatabaseModule, SecurityModule],
  providers: [AuthService, AuthGuard, RecentAdminAuthGuard],
  exports: [AuthService, AuthGuard, RecentAdminAuthGuard],
})
export class AuthModule {}
