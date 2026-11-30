import {
  Inject,
  Injectable,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { DatabaseTransaction } from "../database/database.provider";
import type { PageDto } from "../admin/dto/support.dto";

export const AFFILIATE_PROGRAM = "CARVD_AFFILIATE_PROGRAM";
export interface AffiliateProgramDetails {
  agreementVersion: string;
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
    currency: string;
    amountMinor: number;
    status: "pending" | "approved" | "paid" | "reversed";
  }>;
  balances: Array<{
    currency: string;
    pendingMinor: number;
    approvedMinor: number;
    paidMinor: number;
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
// A missing program adapter must not manufacture an invitation or a zero balance.
const unavailable = async (): Promise<never> => {
  throw new ServiceUnavailableException();
};
export const pendingAffiliateProgram: AffiliateProgramPort = {
  program: unavailable,
  history: unavailable,
  invite: unavailable,
};

@Injectable()
export class AffiliatesService {
  constructor(
    @Inject(AFFILIATE_PROGRAM) private readonly data: AffiliateProgramPort,
  ) {}
  async program(userId: string) {
    const {
      agreementVersion,
      rateBps,
      attributionWindowDays,
      referralCode,
      complimentaryLicenseId,
    } = await this.data.program(userId);
    return {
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
        ({ id, kind, occurredAt, currency, amountMinor, status }) => ({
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
          pendingMinor,
          approvedMinor,
          paidMinor,
        }),
      ),
      nextCursor,
    };
  }
}
