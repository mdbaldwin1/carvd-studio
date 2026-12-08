import {
  applyDecorators,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/auth";
import { RecentAdminAuthGuard } from "../auth/recent-auth.guard";
import { RequireRole } from "../auth/roles.decorator";
import { strictValidationPipe } from "../common/validation";
import { AdminService } from "./admin.service";
import {
  ActivationLimitDto,
  commandContext,
  ConfirmDto,
  CustomerSearchDto,
  InviteDto,
  HistoryPageDto,
  PageDto,
} from "./dto/support.dto";
import { SupportQueries } from "./support-queries";

const SensitivePost = (path: string) =>
  applyDecorators(Post(path), HttpCode(200), UseGuards(RecentAdminAuthGuard));
const TargetId = () => Param("id", new ParseUUIDPipe());
const Page = () => Query(strictValidationPipe(PageDto));
const HistoryPage = () => Query(strictValidationPipe(HistoryPageDto));
const Confirmed = () => Body(strictValidationPipe(ConfirmDto));

@Controller("admin")
@RequireRole("admin")
export class AdminController {
  constructor(
    @Inject(AdminService) private readonly admin: AdminService,
    @Inject(SupportQueries) private readonly queries: SupportQueries,
  ) {}
  @Get("summary") summary() {
    return this.queries.summary();
  }
  @Get("customers") customers(@Page() page: PageDto) {
    return this.queries.customers(page);
  }
  @Post("customers/search")
  @HttpCode(200)
  search(
    @Body(strictValidationPipe(CustomerSearchDto)) body: CustomerSearchDto,
  ) {
    return this.queries.customers(body, body);
  }
  @Get("customers/:id") customer(@TargetId() id: string) {
    return this.queries.customer(id);
  }
  @Get("customers/:id/audit") customerAudit(
    @TargetId() id: string,
    @HistoryPage() page: HistoryPageDto,
  ) {
    return this.queries.audit(page, id);
  }
  @Get("customers/:id/certificates") certificates(
    @TargetId() id: string,
    @HistoryPage() page: HistoryPageDto,
  ) {
    return this.queries.certificates(id, page);
  }
  @Get("customers/:id/:section") section(
    @TargetId() id: string,
    @Param("section") section: string,
    @Page() page: PageDto,
  ) {
    return this.queries.section(id, section, page);
  }
  @Get("licenses") licenses(@Page() page: PageDto) {
    return this.queries.licenses(page);
  }
  @Get("audit") audit(@HistoryPage() page: HistoryPageDto) {
    return this.queries.audit(page);
  }
  @SensitivePost("licenses/:id/reveal")
  reveal(
    @Req() req: AuthenticatedRequest,
    @TargetId() id: string,
    @Confirmed() body: ConfirmDto,
  ) {
    return this.admin.reveal(commandContext(req, body), id, "license");
  }
  @SensitivePost("customers/:id/reveal-email")
  email(
    @Req() req: AuthenticatedRequest,
    @TargetId() id: string,
    @Confirmed() body: ConfirmDto,
  ) {
    return this.admin.reveal(commandContext(req, body), id, "customer");
  }
  @SensitivePost("customers/:id/licenses")
  issue(
    @Req() req: AuthenticatedRequest,
    @TargetId() id: string,
    @Body(strictValidationPipe(ActivationLimitDto)) body: ActivationLimitDto,
  ) {
    return this.admin.issue(
      commandContext(req, body),
      id,
      body.activationLimit,
    );
  }
  @SensitivePost("licenses/:id/replace")
  replace(
    @Req() req: AuthenticatedRequest,
    @TargetId() id: string,
    @Confirmed() body: ConfirmDto,
  ) {
    return this.admin.replace(commandContext(req, body), id);
  }
  @SensitivePost("licenses/:id/activation-limit")
  limit(
    @Req() req: AuthenticatedRequest,
    @TargetId() id: string,
    @Body(strictValidationPipe(ActivationLimitDto)) body: ActivationLimitDto,
  ) {
    return this.admin.limit(
      commandContext(req, body),
      id,
      body.activationLimit,
    );
  }
  @SensitivePost("licenses/:id/revoke")
  revoke(
    @Req() req: AuthenticatedRequest,
    @TargetId() id: string,
    @Confirmed() body: ConfirmDto,
  ) {
    return this.admin.revoke(commandContext(req, body), id);
  }
  @SensitivePost("devices/:id/deactivate")
  deactivate(
    @Req() req: AuthenticatedRequest,
    @TargetId() id: string,
    @Confirmed() body: ConfirmDto,
  ) {
    return this.admin.deactivate(commandContext(req, body), id);
  }
  @SensitivePost("licenses/:id/resend")
  resend(
    @Req() req: AuthenticatedRequest,
    @TargetId() id: string,
    @Confirmed() body: ConfirmDto,
  ) {
    return this.admin.resend(commandContext(req, body), id);
  }
  @SensitivePost("affiliate-invitations")
  invite(
    @Req() req: AuthenticatedRequest,
    @Body(strictValidationPipe(InviteDto)) body: InviteDto,
  ) {
    return this.admin.invite(commandContext(req, body), body.email);
  }
}
