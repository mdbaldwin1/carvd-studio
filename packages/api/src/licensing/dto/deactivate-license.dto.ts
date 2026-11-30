import { IsString, Matches, MaxLength, ValidateIf } from "class-validator";
import type { DeactivateLicenseRequest } from "../contracts/license.contracts";
import { ValidateLicenseDto } from "./validate-license.dto";

export class DeactivateLicenseDto
  extends ValidateLicenseDto
  implements DeactivateLicenseRequest
{
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsString()
  @MaxLength(256)
  @Matches(/^(?=[\s\S]*\S)[^\0]*$/)
  legacyInstanceId?: string;
}
