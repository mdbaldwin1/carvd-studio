import { Body, Controller, HttpCode, Inject, Post } from "@nestjs/common";
import { strictValidationPipe } from "../common/validation";
import { ActivateLicenseDto } from "./dto/activate-license.dto";
import { ValidateLicenseDto } from "./dto/validate-license.dto";
import { DeactivateLicenseDto } from "./dto/deactivate-license.dto";
import { LicensingService } from "./licensing.service";

@Controller("licenses")
export class LicensingController {
  constructor(
    @Inject(LicensingService) private readonly licensing: LicensingService,
  ) {}

  @Post("activate")
  @HttpCode(200)
  activate(
    @Body(strictValidationPipe(ActivateLicenseDto)) body: ActivateLicenseDto,
  ) {
    return this.licensing.activate(body);
  }

  @Post("validate")
  @HttpCode(200)
  validate(
    @Body(strictValidationPipe(ValidateLicenseDto)) body: ValidateLicenseDto,
  ) {
    return this.licensing.validate(body);
  }

  @Post("deactivate")
  @HttpCode(200)
  deactivate(
    @Body(strictValidationPipe(DeactivateLicenseDto))
    body: DeactivateLicenseDto,
  ) {
    return this.licensing.deactivate(body);
  }
}
