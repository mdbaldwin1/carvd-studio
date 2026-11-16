import { Inject, Injectable } from "@nestjs/common";
import { LicenseRepository } from "../database/license.repository";
import {
  isEntitlementActive,
  type EntitlementReader,
} from "../database/contracts";
export { isEntitlementActive } from "../database/contracts";

@Injectable()
export class EntitlementsService {
  constructor(
    @Inject(LicenseRepository) private readonly repository: EntitlementReader,
  ) {}
  async hasActiveEntitlement(
    customerId: string,
    code: "desktop_v1",
    at: Date,
  ): Promise<boolean> {
    return (await this.repository.listEntitlements(customerId, code)).some(
      (grant) => isEntitlementActive(grant, at),
    );
  }
}
