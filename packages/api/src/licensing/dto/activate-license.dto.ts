import { Type } from "class-transformer";
import {
  IsIn,
  IsObject,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from "class-validator";
import type { ActivateLicenseRequest } from "../contracts/license.contracts";
import { ValidateLicenseDto } from "./validate-license.dto";

export class LicenseClientDto {
  @IsString()
  @MaxLength(64)
  @Matches(
    /^1\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/,
  )
  version!: string;

  @IsIn(["darwin", "win32", "linux"])
  platform!: string;
}

export class ActivateLicenseDto
  extends ValidateLicenseDto
  implements ActivateLicenseRequest
{
  @IsString()
  @MaxLength(128)
  @Matches(/^(?=[\s\S]*\S)[^\0]*$/)
  deviceName!: string;

  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsString()
  @MaxLength(256)
  @Matches(/^(?=[\s\S]*\S)[^\0]*$/)
  legacyInstanceId?: string;

  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => LicenseClientDto)
  client?: LicenseClientDto;
}
