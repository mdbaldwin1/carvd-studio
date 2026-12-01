import { BadRequestException } from "@nestjs/common";
import { Transform } from "class-transformer";
import {
  Equals,
  IsEmail,
  IsIn,
  IsInt,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";
import type { AuthenticatedRequest } from "../../auth/auth";

const optional = () =>
  ValidateIf((_object, value: unknown) => value !== undefined);
class PageLimitDto {
  @optional()
  @Transform(({ value }) =>
    typeof value === "string" && /^[1-9][0-9]{0,2}$/.test(value)
      ? Number(value)
      : value,
  )
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
export class PageDto extends PageLimitDto {
  @optional()
  @IsUUID()
  cursor?: string;
}
export class HistoryPageDto extends PageLimitDto {
  @optional()
  @IsString()
  @MaxLength(64)
  cursor?: string;
}
export class CustomerSearchDto extends PageDto {
  @optional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @optional()
  @IsUUID()
  customerId?: string;

  @optional()
  @IsIn(["lemonsqueezy", "stripe", "manual"])
  provider?: "lemonsqueezy" | "stripe" | "manual";

  @optional()
  @IsString()
  @Matches(/^(?=[\s\S]*\S)[^\0]+$/)
  @MaxLength(256)
  providerOrderId?: string;

  @optional()
  @IsString()
  // Imported suffixes come from String.slice(-4), which counts UTF-16 units.
  @Matches(/^[^\0]{4}$/)
  licenseSuffix?: string;
}

export class ConfirmDto {
  @Equals(true) confirm!: true;
}
export class ActivationLimitDto extends ConfirmDto {
  @IsInt() @Min(1) @Max(2147483647) activationLimit!: number;
}
export class InviteDto extends ConfirmDto {
  @Transform(({ value }) =>
    typeof value === "string" ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

export function commandContext(
  request: AuthenticatedRequest,
  confirmation: ConfirmDto,
) {
  const idempotencyKey = request.get("Idempotency-Key");
  if (
    confirmation.confirm !== true ||
    !idempotencyKey ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(idempotencyKey)
  )
    throw new BadRequestException();
  return {
    actorId: request.auth.userId,
    requestId: request.res!.locals.requestId as string,
    idempotencyKey,
  };
}

export function pageOf<T extends { id: string }>(
  rows: T[],
  limit: number,
  cursor: (row: T) => string = (row) => row.id,
) {
  const items = rows.slice(0, limit);
  return {
    items,
    nextCursor: rows.length > limit ? cursor(items[items.length - 1]!) : null,
  };
}
