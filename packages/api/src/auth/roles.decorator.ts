import { applyDecorators, SetMetadata, UseGuards } from "@nestjs/common";
import { AuthGuard } from "./auth.guard";
import type { Role } from "./auth";

export const REQUIRED_ROLES = Symbol("required-roles");
export const RequireRole = (...roles: [Role, ...Role[]]) =>
  applyDecorators(SetMetadata(REQUIRED_ROLES, roles), UseGuards(AuthGuard));
