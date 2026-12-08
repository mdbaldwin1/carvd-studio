import {
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthService, type AuthenticatedRequest, type Role } from "./auth";
import { OWN_AFFILIATE_HISTORY, REQUIRED_ROLES } from "./roles.decorator";

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthService) private readonly auth: Pick<AuthService, "principal">,
  ) {}
  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const principal = await this.auth.principal(request);
    if (!principal) throw new UnauthorizedException();
    const roles = this.reflector.getAllAndOverride<Role[]>(REQUIRED_ROLES, [
      context.getHandler(),
      context.getClass(),
    ]);
    const ownHistory =
      principal.role === "affiliate" &&
      ["GET", "HEAD"].includes(request.method) &&
      this.reflector.get<boolean>(OWN_AFFILIATE_HISTORY, context.getHandler());
    if (
      !principal.emailVerified ||
      (principal.suspended && !ownHistory) ||
      (roles && !roles.includes(principal.role))
    )
      throw new ForbiddenException();
    request.auth = principal;
    return true;
  }
}
