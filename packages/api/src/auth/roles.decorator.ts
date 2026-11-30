import { applyDecorators, SetMetadata, UseGuards } from "@nestjs/common";
import { AuthGuard } from "./auth.guard";
import type { Role } from "./auth";

export const REQUIRED_ROLES = Symbol("required-roles");
export const RequireRole = (...roles: [Role, ...Role[]]) =>
  applyDecorators(SetMetadata(REQUIRED_ROLES, roles), UseGuards(AuthGuard));

export const OWN_AFFILIATE_HISTORY = Symbol("own-affiliate-history");
/** The decorated read must select history by the authenticated affiliate's userId. */
export const RequireOwnAffiliateHistory = (): MethodDecorator =>
  applyDecorators(
    RequireRole("affiliate"),
    SetMetadata(OWN_AFFILIATE_HISTORY, true),
  );
