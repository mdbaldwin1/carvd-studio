import { Headers } from "@nestjs/common";
import { authorizeCron } from "../common/cron-authorization";
import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  Equals,
  IsIn,
  IsUUID,
  IsInt,
  Max,
  Min,
  ValidateIf,
  Matches,
} from "class-validator";
import type { Request, Response } from "express";
import { commandContext, ConfirmDto, PageDto } from "../admin/dto/support.dto";
import type { AuthenticatedRequest } from "../auth/auth";
import { RequireRole } from "../auth/roles.decorator";
import { RecentAdminAuthGuard } from "../auth/recent-auth.guard";
import { trustedClientAddress } from "../common/client-address";
import { strictValidationPipe } from "../common/validation";
import { Configuration } from "../config/configuration";
import { AffiliateRepository } from "../database/affiliate.repository";

class CodeDto {
  @Matches(/^[a-zA-Z0-9_-]{1,64}$/) code!: string;
}
class ClaimDto {
  @IsUUID() invitationId!: string;
  @Matches(/^[a-zA-Z0-9._-]{1,64}$/) agreementVersion!: string;
  @Matches(/^[a-zA-Z0-9_-]{43}$/) claimToken!: string;
  @Equals(true) accept!: true;
}

@Controller()
export class ReferralController {
  constructor(
    @Inject(AffiliateRepository) private readonly repo: AffiliateRepository,
    @Inject(Configuration) private readonly config: Configuration,
  ) {}
  @Get("affiliate/invitation")
  @RequireRole("customer", "affiliate")
  invitation(@Req() req: AuthenticatedRequest) {
    return this.repo.invitations(req.auth.userId);
  }
  @Post("affiliate/claim")
  @HttpCode(200)
  @RequireRole("customer", "affiliate")
  claim(
    @Req() req: AuthenticatedRequest,
    @Body(strictValidationPipe(ClaimDto)) body: ClaimDto,
  ) {
    return this.repo.claim(
      req.auth.userId,
      body.invitationId,
      body.agreementVersion,
      body.claimToken,
    );
  }
  @Post("referrals/exchange")
  @HttpCode(200)
  async exchange(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body(strictValidationPipe(CodeDto)) body: CodeDto,
  ) {
    const boundary = this.config.authBoundary;
    if (
      !boundary.trustedOrigins.includes(req.headers.origin ?? "") ||
      !boundary.allowedHosts.includes(req.headers.host?.toLowerCase() ?? "")
    )
      throw new ForbiddenException();
    const cookie = await this.repo.exchangeCookie(
      body.code,
      trustedClientAddress(req) ?? "unknown",
    );
    if (cookie)
      res.cookie("carvd_referral", cookie.token, {
        httpOnly: true,
        secure: boundary.secureCookies,
        sameSite: "lax",
        path: "/",
        maxAge: cookie.maxAge,
      });
    return { accepted: Boolean(cookie) };
  }
}

class CurrencyDto extends ConfirmDto {
  @Matches(/^[A-Z]{3}$/) currency!: string;
}
class ReserveDto extends CurrencyDto {
  @Matches(/^[1-9]\d{0,18}$/) expectedMinor!: string;
}
class BatchDto extends CurrencyDto {
  @IsUUID() batchId!: string;
}
class PayoutDto extends BatchDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/) paidOn!: string;
  @IsIn(["bank_transfer", "check", "payment_service", "other"]) method!: string;
  @Matches(/^[1-9]\d{0,18}$/) expectedMinor!: string;
  @Matches(/^batch-[a-zA-Z0-9_-]{1,48}$/) reference!: string;
}
class AdjustDto extends CurrencyDto {
  @Matches(/^-?[1-9]\d{0,14}$/) amountMinor!: string;
  @IsIn([
    "rounding_correction",
    "sale_correction",
    "payout_correction",
    "contract_correction",
  ])
  reason!: string;
}
class ReviewDto extends ConfirmDto {
  @IsUUID() purchaseId!: string;
  @IsIn(["approve", "decline"]) decision!: string;
}
class StatusDto extends ConfirmDto {
  @IsIn(["active", "suspended"]) status!: string;
}
class CouponDto extends ConfirmDto {
  @Matches(/^[a-zA-Z0-9_-]{1,80}$/) coupon!: string;
}
class LicenseDto extends ConfirmDto {
  @ValidateIf((_o, v: unknown) => v !== undefined)
  @IsUUID()
  customerId?: string;
  @ValidateIf((_o, v: unknown) => v !== undefined)
  @Equals(true)
  createCustomer?: true;
}
class CodeActionDto extends ConfirmDto {
  @IsIn(["generate", "revoke"]) operation!: string;
}
class NoteDto extends ConfirmDto {
  @IsIn([
    "clear",
    "disclosure_follow_up",
    "agreement_follow_up",
    "payout_follow_up",
  ])
  note!: string;
}
class TermsDto extends ConfirmDto {
  @IsInt() @Min(1) @Max(10000) rateBps!: number;
  @IsInt() @Min(1) @Max(365) windowDays!: number;
}
const memberId = () => Param("id", new ParseUUIDPipe());
@Controller("admin/affiliates")
@RequireRole("admin")
export class AffiliateAdminController {
  constructor(
    @Inject(AffiliateRepository) private readonly repo: AffiliateRepository,
  ) {}
  @Get()
  list(@Query(strictValidationPipe(PageDto)) page: PageDto) {
    return this.repo.members({ ...page, limit: page.limit ?? 25 });
  }
  @Get(":id")
  review(
    @memberId() id: string,
    @Query(strictValidationPipe(PageDto)) page: PageDto,
  ) {
    return this.repo.review(id, { ...page, limit: page.limit ?? 25 });
  }
  @Post(":id/approve")
  @HttpCode(200)
  @UseGuards(RecentAdminAuthGuard)
  approve(
    @Req() req: AuthenticatedRequest,
    @memberId() id: string,
    @Body(strictValidationPipe(CurrencyDto)) b: CurrencyDto,
  ) {
    return this.repo.command(commandContext(req, b), id, "approve", {
      currency: b.currency,
    });
  }
  @Post(":id/payout-reservations")
  @HttpCode(200)
  @UseGuards(RecentAdminAuthGuard)
  reserve(
    @Req() req: AuthenticatedRequest,
    @memberId() id: string,
    @Body(strictValidationPipe(ReserveDto)) b: ReserveDto,
  ) {
    return this.repo.command(commandContext(req, b), id, "reserve", {
      currency: b.currency,
      expectedMinor: b.expectedMinor,
    });
  }
  @Post(":id/payout-reservations/abandon")
  @HttpCode(200)
  @UseGuards(RecentAdminAuthGuard)
  abandon(
    @Req() req: AuthenticatedRequest,
    @memberId() id: string,
    @Body(strictValidationPipe(BatchDto)) b: BatchDto,
  ) {
    return this.repo.command(commandContext(req, b), id, "abandon", {
      currency: b.currency,
      batchId: b.batchId,
    });
  }
  @Post(":id/payout")
  @HttpCode(200)
  @UseGuards(RecentAdminAuthGuard)
  payout(
    @Req() req: AuthenticatedRequest,
    @memberId() id: string,
    @Body(strictValidationPipe(PayoutDto)) b: PayoutDto,
  ) {
    return this.repo.command(commandContext(req, b), id, "payout", {
      currency: b.currency,
      reference: b.reference,
      batchId: b.batchId,
      expectedMinor: b.expectedMinor,
      paidOn: b.paidOn,
      method: b.method,
    });
  }
  @Post(":id/adjust")
  @HttpCode(200)
  @UseGuards(RecentAdminAuthGuard)
  adjust(
    @Req() req: AuthenticatedRequest,
    @memberId() id: string,
    @Body(strictValidationPipe(AdjustDto)) b: AdjustDto,
  ) {
    return this.repo.command(commandContext(req, b), id, "adjust", {
      currency: b.currency,
      amountMinor: b.amountMinor,
      reason: b.reason,
    });
  }
  @Post(":id/status")
  @HttpCode(200)
  @UseGuards(RecentAdminAuthGuard)
  status(
    @Req() req: AuthenticatedRequest,
    @memberId() id: string,
    @Body(strictValidationPipe(StatusDto)) b: StatusDto,
  ) {
    return this.repo.command(commandContext(req, b), id, "suspend", {
      status: b.status,
    });
  }
  @Post(":id/coupon")
  @HttpCode(200)
  @UseGuards(RecentAdminAuthGuard)
  coupon(
    @Req() req: AuthenticatedRequest,
    @memberId() id: string,
    @Body(strictValidationPipe(CouponDto)) b: CouponDto,
  ) {
    return this.repo.command(commandContext(req, b), id, "coupon", {
      coupon: b.coupon,
    });
  }
  @Post(":id/review")
  @HttpCode(200)
  @UseGuards(RecentAdminAuthGuard)
  reviewSelf(
    @Req() req: AuthenticatedRequest,
    @memberId() id: string,
    @Body(strictValidationPipe(ReviewDto)) b: ReviewDto,
  ) {
    return this.repo.command(commandContext(req, b), id, "review", {
      purchaseId: b.purchaseId,
      decision: b.decision,
    });
  }
  @Post(":id/code")
  @HttpCode(200)
  @UseGuards(RecentAdminAuthGuard)
  code(
    @Req() req: AuthenticatedRequest,
    @memberId() id: string,
    @Body(strictValidationPipe(CodeActionDto)) b: CodeActionDto,
  ) {
    return this.repo.command(commandContext(req, b), id, "code", {
      operation: b.operation,
    });
  }
  @Post(":id/note")
  @HttpCode(200)
  @UseGuards(RecentAdminAuthGuard)
  note(
    @Req() req: AuthenticatedRequest,
    @memberId() id: string,
    @Body(strictValidationPipe(NoteDto)) b: NoteDto,
  ) {
    return this.repo.command(commandContext(req, b), id, "note", {
      note: b.note,
    });
  }
  @Post(":id/terms")
  @HttpCode(200)
  @UseGuards(RecentAdminAuthGuard)
  terms(
    @Req() req: AuthenticatedRequest,
    @memberId() id: string,
    @Body(strictValidationPipe(TermsDto)) b: TermsDto,
  ) {
    return this.repo.command(commandContext(req, b), id, "terms", {
      rateBps: String(b.rateBps),
      windowDays: String(b.windowDays),
    });
  }
  @Post(":id/complimentary-license")
  @HttpCode(200)
  @UseGuards(RecentAdminAuthGuard)
  license(
    @Req() req: AuthenticatedRequest,
    @memberId() id: string,
    @Body(strictValidationPipe(LicenseDto)) b: LicenseDto,
  ) {
    return this.repo.command(commandContext(req, b), id, "complimentary", {
      ...(b.customerId ? { customerId: b.customerId } : {}),
      ...(b.createCustomer ? { createCustomer: "true" } : {}),
    });
  }
}

@Controller("cron")
export class AffiliateReconciliationController {
  constructor(
    @Inject(AffiliateRepository) private readonly repo: AffiliateRepository,
  ) {}
  @Get("affiliate-reconciliation") run(
    @Headers("authorization") authorization: string | undefined,
  ) {
    authorizeCron(authorization);
    return this.repo.retryPending();
  }
}
