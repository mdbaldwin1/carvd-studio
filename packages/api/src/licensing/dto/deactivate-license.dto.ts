import type { DeactivateLicenseRequest } from "../contracts/license.contracts";
import { ValidateLicenseDto } from "./validate-license.dto";

export class DeactivateLicenseDto
  extends ValidateLicenseDto
  implements DeactivateLicenseRequest {}
