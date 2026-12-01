import { BadRequestException, Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";

export interface AdminCommandContext {
  actorId: string;
  requestId: string;
  idempotencyKey: string;
}
export type AffiliateAction =
  | "reserve"
  | "abandon"
  | "approve"
  | "payout"
  | "adjust"
  | "suspend"
  | "coupon"
  | "complimentary"
  | "terms"
  | "review"
  | "code"
  | "note";
export type AuditCommand = AdminCommandContext & { targetId: string } & (
    | { action: "license.issue" | "license.limit"; activationLimit: number }
    | {
        action:
          | "license.replace"
          | "license.reveal"
          | "license.revoke"
          | "device.deactivate"
          | "customer.reveal-email"
          | "license.resend";
      }
    | { action: "affiliate.invite"; emailHmac: string }
    | { action: `affiliate.${AffiliateAction}`; inputHash: string }
  );

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const identifier = (value: unknown) =>
  typeof value === "string" &&
  /^[a-z0-9_-]{1,128}$/i.test(value) &&
  !/carvd1-/i.test(value);
const uuid = (value: unknown) =>
  typeof value === "string" &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

@Injectable()
export class AuditService {
  prepare(command: AuditCommand) {
    if (
      !identifier(command.actorId) ||
      !identifier(command.requestId) ||
      !uuid(command.targetId) ||
      typeof command.idempotencyKey !== "string" ||
      !command.idempotencyKey.trim() ||
      command.idempotencyKey.length > 256
    )
      throw new BadRequestException("invalid_admin_command");
    const common = {
      action: command.action,
      actorId: command.actorId,
      // The caller may put a legacy key in the external correlation header.
      requestId: digest("admin-request-id\0" + command.requestId),
      targetId: command.targetId.toLowerCase(),
      idempotencyHash: digest(command.idempotencyKey),
    };
    switch (command.action) {
      case "license.issue":
      case "license.limit":
        if (
          !Number.isInteger(command.activationLimit) ||
          command.activationLimit < 1 ||
          command.activationLimit > 2147483647
        )
          throw new BadRequestException("invalid_admin_command");
        return {
          ...common,
          targetType:
            command.action === "license.issue"
              ? ("customer" as const)
              : ("license" as const),
          payloadHash: digest(JSON.stringify([command.activationLimit])),
        };
      case "affiliate.reserve":
      case "affiliate.abandon":
      case "affiliate.approve":
      case "affiliate.payout":
      case "affiliate.adjust":
      case "affiliate.suspend":
      case "affiliate.coupon":
      case "affiliate.review":
      case "affiliate.code":
      case "affiliate.note":
      case "affiliate.terms":
      case "affiliate.complimentary":
        if (!/^[a-f0-9]{64}$/.test(command.inputHash))
          throw new BadRequestException();
        return {
          ...common,
          targetType: "affiliate" as const,
          payloadHash: command.inputHash,
        };
      case "affiliate.invite":
        if (!/^[a-f0-9]{64}$/.test(command.emailHmac))
          throw new BadRequestException("invalid_admin_command");
        return {
          ...common,
          targetType: "affiliate_invitation" as const,
          payloadHash: digest(command.emailHmac),
        };
      case "device.deactivate":
        return {
          ...common,
          targetType: "device" as const,
          payloadHash: digest("[]"),
        };
      case "customer.reveal-email":
        return {
          ...common,
          targetType: "customer" as const,
          payloadHash: digest("[]"),
        };
      case "license.reveal":
      case "license.revoke":
      case "license.resend":
      case "license.replace":
        return {
          ...common,
          targetType: "license" as const,
          payloadHash: digest("[]"),
        };
      default:
        throw new BadRequestException("invalid_admin_command");
    }
  }

  metadata(command: AuditCommand, resultId: string) {
    if (!uuid(resultId)) throw new Error("invalid_audit_result");
    switch (command.action) {
      case "license.issue":
        return {
          licenseId: resultId,
          activationLimit: command.activationLimit,
        };
      case "license.replace":
        return {
          successorLicenseId: resultId,
          offlineCertificatesRemainValid: true,
        };
      case "license.limit":
        return { activationLimit: command.activationLimit };
      default:
        return {};
    }
  }
}
