import {
  ForbiddenException,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import type { AuthenticatedRequest } from "./auth";

export class RecentAdminAuthRequired extends ForbiddenException {}

@Injectable()
export class RecentAdminAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const { auth } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!auth || auth.role !== "admin" || !auth.emailVerified || auth.suspended)
      throw new ForbiddenException();
    if (!auth.totpVerifiedAt) throw new RecentAdminAuthRequired();
    const age = Date.now() - auth.totpVerifiedAt.getTime();
    if (!(age >= 0 && age <= 10 * 60 * 1000))
      throw new RecentAdminAuthRequired();
    return true;
  }
}
