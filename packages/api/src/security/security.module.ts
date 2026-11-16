import { Module } from "@nestjs/common";
import { Configuration } from "../config/configuration";
import { LicenseKeyService } from "./license-key.service";
import { CertificateService } from "./certificate.service";

@Module({
  providers: [Configuration, LicenseKeyService, CertificateService],
  exports: [Configuration, LicenseKeyService, CertificateService],
})
export class SecurityModule {}
