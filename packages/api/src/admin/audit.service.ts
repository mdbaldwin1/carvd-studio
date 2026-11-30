import { BadRequestException, Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";

export interface AdminCommandContext {
  actorId: string;
  requestId: string;
  idempotencyKey: string;
}
export type AuditCommand = AdminCommandContext & { targetId: string } & (
    | { action: "license.issue"; activationLimit: number }
    | { action: "license.replace" }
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
        if (
          !Number.isInteger(command.activationLimit) ||
          command.activationLimit < 1 ||
          command.activationLimit > 2147483647
        )
          throw new BadRequestException("invalid_admin_command");
        return {
          ...common,
          targetType: "customer" as const,
          payloadHash: digest(JSON.stringify([command.activationLimit])),
        };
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

  metadata(command: AuditCommand, licenseId: string) {
    if (!uuid(licenseId)) throw new Error("invalid_audit_result");
    return command.action === "license.issue"
      ? { licenseId, activationLimit: command.activationLimit }
      : { successorLicenseId: licenseId, offlineCertificatesRemainValid: true };
  }
}
