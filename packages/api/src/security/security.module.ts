import { Module } from "@nestjs/common";
import { Configuration } from "../config/configuration";
import { LicenseKeyService } from "./license-key.service";
import { FieldEncryptionService } from "./field-encryption.service";
import { CertificateService } from "./certificate.service";

@Module({
  providers: [
    Configuration,
    LicenseKeyService,
    CertificateService,
    FieldEncryptionService,
  ],
  exports: [
    Configuration,
    LicenseKeyService,
    CertificateService,
    FieldEncryptionService,
  ],
})
export class SecurityModule {}
