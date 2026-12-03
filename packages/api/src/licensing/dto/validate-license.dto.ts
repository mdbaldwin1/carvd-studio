import { IsString, IsUUID, Matches, MaxLength } from "class-validator";
import type { ValidateLicenseRequest } from "../contracts/license.contracts";

export class ValidateLicenseDto implements ValidateLicenseRequest {
  @IsString()
  @MaxLength(512)
  @Matches(/[^\t\n\v\f\r ]/)
  licenseKey!: string;

  @IsUUID("4")
  installationId!: string;
}
