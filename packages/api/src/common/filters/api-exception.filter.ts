import {
  ArgumentsHost,
  Catch,
  HttpException,
  type ExceptionFilter,
} from "@nestjs/common";
import type { Response } from "express";
import { CheckoutConflict } from "../../commerce/stripe/checkout-conflict";
import { RecentAdminAuthRequired } from "../../auth/recent-auth.guard";
import {
  LicenseSecurityError,
  type LicenseApiErrorCode,
  type LicenseApiErrorResponse,
} from "../../licensing/contracts/license.contracts";

const statusByCode: Record<LicenseApiErrorCode, number> = {
  invalid_request: 400,
  invalid_license: 400,
  license_disabled: 403,
  license_revoked: 403,
  entitlement_inactive: 403,
  activation_limit_reached: 409,
  activation_not_found: 404,
  invalid_certificate: 400,
  unknown_signing_key: 400,
  device_mismatch: 403,
  internal_error: 500,
};

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    let status = 500;
    let code: LicenseApiErrorCode = "internal_error";
    if (exception instanceof LicenseSecurityError) {
      code = exception.code;
      status = statusByCode[code];
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      if (exception instanceof CheckoutConflict)
        response.setHeader("Carvd-Checkout-Action", exception.action);
      if (
        status === 409 &&
        exception.message === "affiliate_reconciliation_pending"
      )
        response.setHeader("Carvd-Affiliate-Action", "reconciliation-pending");
      if (exception instanceof RecentAdminAuthRequired)
        response.setHeader("Carvd-Auth-Challenge", "recent-totp");
      code = status >= 500 ? "internal_error" : "invalid_request";
    } else if (
      typeof exception === "object" &&
      exception !== null &&
      "type" in exception
    ) {
      // Express parser errors are not HttpExceptions. Never echo their body/message.
      switch (exception.type) {
        case "entity.too.large":
          status = 413;
          code = "invalid_request";
          break;
        case "entity.parse.failed":
          status = 400;
          code = "invalid_request";
          break;
        case "encoding.unsupported":
        case "charset.unsupported":
          status = 415;
          code = "invalid_request";
          break;
      }
    }
    const body: LicenseApiErrorResponse = {
      error: {
        code,
        message:
          code === "internal_error"
            ? "An internal error occurred."
            : code === "invalid_request"
              ? "Invalid request."
              : "License request could not be completed.",
      },
      requestId: response.locals.requestId,
    };
    response.setHeader("Cache-Control", "no-store");
    response.status(status).json(body);
  }
}
