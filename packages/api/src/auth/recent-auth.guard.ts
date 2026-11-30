import {
  ForbiddenException,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import type { AuthenticatedRequest } from "./auth";

@Injectable()
export class RecentAdminAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const { auth } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (
      !auth ||
      auth.role !== "admin" ||
      !auth.emailVerified ||
      auth.suspended ||
      !auth.totpVerifiedAt
    )
      throw new ForbiddenException();
    const age = Date.now() - auth.totpVerifiedAt.getTime();
    if (!(age >= 0 && age <= 10 * 60 * 1000)) throw new ForbiddenException();
    return true;
  }
}
