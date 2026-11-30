import { currencyExponent } from "./commission.service";
import { Inject, Injectable } from "@nestjs/common";
import type { DatabaseTransaction } from "../database/database.provider";
import type { PageDto } from "../admin/dto/support.dto";

export const AFFILIATE_PROGRAM = "CARVD_AFFILIATE_PROGRAM";
export interface AffiliateProgramDetails {
  agreementVersion: string;
  agreement?: string;
  disclosure?: string;
  holdDays?: number;
  rateBps: number;
  attributionWindowDays: number;
  referralCode: string | null;
  complimentaryLicenseId: string | null;
}
export interface AffiliateHistory {
  items: Array<{
    id: string;
    kind: "sale" | "payout" | "adjustment";
    occurredAt: string;
    paidOn?: string;
    method?: string;
    currency: string;
    amountMinor: number | string;
    status: "pending" | "approved" | "paid" | "reversed";
  }>;
  balances: Array<{
    currency: string;
    pendingMinor: number | string;
    approvedMinor: number | string;
    paidMinor: number | string;
  }>;
  nextCursor: string | null;
}
export interface AffiliateProgramPort {
  program(userId: string): Promise<AffiliateProgramDetails>;
  history(
    userId: string,
    page: { limit: number; cursor?: string },
  ): Promise<AffiliateHistory>;
  invite(
    tx: DatabaseTransaction,
    input: { invitationId: string; email: string },
  ): Promise<void>;
}
@Injectable()
export class AffiliatesService {
  constructor(
    @Inject(AFFILIATE_PROGRAM) private readonly data: AffiliateProgramPort,
  ) {}
  async program(userId: string) {
    const {
      agreement,
      disclosure,
      holdDays,
      agreementVersion,
      rateBps,
      attributionWindowDays,
      referralCode,
      complimentaryLicenseId,
    } = await this.data.program(userId);
    return {
      agreement,
      disclosure,
      holdDays,
      agreementVersion,
      rateBps,
      attributionWindowDays,
      referralCode,
      complimentaryLicenseId,
    };
  }
  async history(userId: string, page: PageDto) {
    const { items, balances, nextCursor } = await this.data.history(userId, {
      limit: page.limit ?? 25,
      cursor: page.cursor,
    });
    return {
      items: items.map(
        ({
          id,
          kind,
          occurredAt,
          currency,
          amountMinor,
          status,
          paidOn,
          method,
        }) => ({
          ...(kind === "payout" && paidOn && method ? { paidOn, method } : {}),
          id,
          kind,
          occurredAt,
          currency,
          amountMinor,
          status,
        }),
      ),
      balances: balances.map(
        ({ currency, pendingMinor, approvedMinor, paidMinor }) => ({
          currency,
          minorUnitDigits: currencyExponent(currency),
          pendingMinor,
          approvedMinor,
          paidMinor,
        }),
      ),
      nextCursor,
    };
  }
}
