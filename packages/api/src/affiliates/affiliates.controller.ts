import { Controller, Get, Inject, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/auth";
import {
  RequireOwnAffiliateHistory,
  RequireRole,
} from "../auth/roles.decorator";
import { PageDto } from "../admin/dto/support.dto";
import { strictValidationPipe } from "../common/validation";
import { AffiliatesService } from "./affiliates.service";

@Controller("affiliate")
export class AffiliatesController {
  constructor(
    @Inject(AffiliatesService) private readonly affiliates: AffiliatesService,
  ) {}
  @Get("program")
  @RequireRole("affiliate")
  program(@Req() req: AuthenticatedRequest) {
    return this.affiliates.program(req.auth.userId);
  }
  @Get("history")
  @RequireOwnAffiliateHistory()
  history(
    @Req() req: AuthenticatedRequest,
    @Query(strictValidationPipe(PageDto)) page: PageDto,
  ) {
    return this.affiliates.history(req.auth.userId, page);
  }
}
