import { exactInteger } from "./exact-integer";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql, type SQLWrapper } from "drizzle-orm";
import type {
  AffiliateProgramPort,
  AffiliateHistory,
} from "../affiliates/affiliates.service";
import {
  attributionAmounts,
  commissionDue,
  currencyExponent,
} from "../affiliates/commission.service";
import {
  issueToken,
  referralHash,
  settlementIdentityHmac,
} from "../affiliates/referral-token.service";
import type {
  AdminCommandContext,
  AffiliateAction,
} from "../admin/audit.service";
import { Configuration } from "../config/configuration";
import { AdminRepository } from "./admin.repository";
import {
  DRIZZLE_DATABASE,
  type DatabaseAccess,
  type DatabaseTransaction,
} from "./database.provider";
import { RecoveryRepository, customerEmailHmac } from "./recovery.repository";
import {
  affiliateSettlementJobs,
  stripePurchaseIntents,
  affiliateAcceptances,
  customerAccounts,
  deliveryOutbox,
  affiliateEntries,
  affiliateInvitations,
  affiliateMembers,
  affiliateTerms,
  authUsers,
  appProfiles,
  customers,
} from "./schema";

export type AffiliateSource = {
  category:
    | "sale"
    | "refund"
    | "dispute"
    | "manual_adjustment"
    | "payout"
    | "review";
  eventId?: string;
  resource: string;
  refundIds?: string[];
};
export interface SettledReferral {
  source: AffiliateSource;
  buyerTag?: string | null;
  buyerCustomerId?: string | null;
  newPurchase?: boolean;
  purchaseId: string;
  attributionId: string | null;
  couponIds: string[];
  currency: string;
  net: number;
  total: number;
  refunded: number;
  disputed: boolean;
}
type SaleSnapshot = {
  affiliate_id: string;
  net: string;
  total: string;
  rate_bps: number;
  currency: string;
  eligibility: string;
  matures_at: string;
};
type Member = typeof affiliateMembers.$inferSelect;
type Page = { limit: number; cursor?: string };
const entryState = sql`case when e.kind='payout' or allocation.entry_id is not null then 'paid' when approval.entry_id is not null then 'approved' else 'pending' end`;
const entryJoins = sql`from affiliate_entries e
  left join affiliate_approvals approval on approval.entry_id=e.id
  left join affiliate_allocations allocation on allocation.entry_id=e.id`;
const active = sql`join app_profiles profile on profile.user_id=m.user_id and profile.role='affiliate' and not profile.suspended
  join auth_users u on u.id=m.user_id and u.email_verified`;
// Memberships and immutable receipts may name an earlier key. Follow only the
// recorded replacements for that customer and entitlement. UNION also bounds a corrupt cycle.
function currentComplimentaryLicense(origin: SQLWrapper | string) {
  return sql<string | null>`(with recursive chain as (
    select id,customer_id,entitlement_id,replaced_by_license_id from licenses where id=${origin}
    union
    select l.id,l.customer_id,l.entitlement_id,l.replaced_by_license_id from licenses l
    join chain c on l.id=c.replaced_by_license_id and l.customer_id=c.customer_id and l.entitlement_id=c.entitlement_id
  ) select id from chain where replaced_by_license_id is null)`;
}

async function resolveComplimentaryLicense(
  db: Pick<DatabaseTransaction, "execute">,
  origin: string,
) {
  const result = await db.execute<{ id: string | null }>(
    sql`select ${currentComplimentaryLicense(origin)} as id`,
  );
  const current = result.rows[0]?.id;
  if (!current) throw new ConflictException("invalid_license_replacement");
  return current;
}

const reasons = [
  "rounding_correction",
  "sale_correction",
  "payout_correction",
  "contract_correction",
];

@Injectable()
export class AffiliateRepository implements AffiliateProgramPort {
  private readonly logger = new Logger(AffiliateRepository.name);
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly access: DatabaseAccess,
    @Inject(Configuration) private readonly config: Configuration,
    @Inject(AdminRepository) private readonly admin: AdminRepository,
    @Inject(RecoveryRepository) private readonly recovery: RecoveryRepository,
  ) {}
  private emailHash(email: string) {
    return customerEmailHmac(email, this.config.licenseKeyHmacPepper);
  }
  private claimToken(id: string, version: string) {
    return createHmac("sha256", this.config.licenseKeyHmacPepper)
      .update("affiliate-invitation-issue\0")
      .update(id)
      .update("\0")
      .update(version)
      .digest("base64url");
  }
  private claimHash(token: string) {
    return createHmac("sha256", this.config.licenseKeyHmacPepper)
      .update("affiliate-invitation-check\0")
      .update(token)
      .digest("hex");
  }
  async invite(
    tx: DatabaseTransaction,
    input: { invitationId: string; email: string },
  ) {
    await tx.insert(affiliateInvitations).values({
      id: input.invitationId,
      emailHash: this.emailHash(input.email),
      claimHash: this.claimHash(this.claimToken(input.invitationId, "1")),
      version: "1",
    });
  }
  async invitations(userId: string) {
    const db = this.access.get();
    const [user] = await db
      .select()
      .from(authUsers)
      .where(and(eq(authUsers.id, userId), eq(authUsers.emailVerified, true)));
    if (!user) throw new ForbiddenException();
    const result = await db.execute<{
      id: string;
      version: string;
      agreement: string;
      disclosure: string;
    }>(sql`select i.id,t.version,t.agreement,t.disclosure
      from affiliate_invitations i left join affiliate_members m on m.id=i.id join affiliate_terms t on t.version=coalesce(m.offered_version,i.version)
      where (m.user_id=${userId} and m.offered_version is not null) or (i.email_hash=${this.emailHash(user.email)} and m.id is null and not exists(select 1 from affiliate_members s where s.user_id=${userId})) order by i.created_at desc,i.id limit 1`);
    const row = result.rows[0];
    return {
      invitation: row
        ? { ...row, claimToken: this.claimToken(row.id, row.version) }
        : null,
    };
  }
  async claim(
    userId: string,
    invitationId: string,
    version: string,
    token: string,
  ) {
    return this.access.get().transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('carvd-commerce'))`,
      );
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('carvd-affiliate-eligibility'))`,
      );
      const [user] = await tx
        .select()
        .from(authUsers)
        .where(eq(authUsers.id, userId))
        .for("update");
      if (!user?.emailVerified) throw new ForbiddenException();
      const hash = this.emailHash(user.email);
      const [existing] = await tx
        .select()
        .from(affiliateMembers)
        .where(eq(affiliateMembers.userId, userId))
        .for("update");
      if (existing && existing.id !== invitationId)
        throw new ConflictException();
      const [invite] = await tx
        .select()
        .from(affiliateInvitations)
        .where(eq(affiliateInvitations.id, invitationId))
        .for("update");
      if (
        !invite ||
        !token ||
        invite.claimHash !== this.claimHash(token) ||
        (existing
          ? version !== (existing.offeredVersion ?? existing.version)
          : invite.emailHash !== hash || version !== invite.version)
      )
        throw new ForbiddenException();
      const promoted =
        await tx.execute(sql`insert into app_profiles(user_id,role) values(${userId},'affiliate')
        on conflict(user_id) do update set role='affiliate' where app_profiles.role in ('affiliate','customer') and not app_profiles.suspended returning user_id`);
      if (!promoted.rowCount) throw new ForbiddenException();
      if (!existing) {
        const owners = await tx
          .select({ id: customers.id })
          .from(customers)
          .where(eq(customers.emailHash, hash))
          .limit(2);
        const saved = await tx
          .insert(affiliateMembers)
          .values({
            id: invite.id,
            userId,
            version,
            code: randomBytes(12).toString("hex"),
          })
          .onConflictDoNothing()
          .returning();
        if (!saved.length) throw new ConflictException();
        if (owners.length === 1)
          await tx
            .insert(customerAccounts)
            .values({ userId, customerId: owners[0]!.id })
            .onConflictDoNothing();
      }
      if (existing?.offeredVersion)
        await tx
          .update(affiliateMembers)
          .set({ version, offeredVersion: null, acceptedAt: new Date() })
          .where(eq(affiliateMembers.id, invite.id));
      await tx
        .insert(affiliateAcceptances)
        .values({
          affiliateId: invite.id,
          version,
          acceptedAt: sql`clock_timestamp()`,
        })
        .onConflictDoNothing();
      await tx
        .update(affiliateInvitations)
        .set({ claimHash: null })
        .where(eq(affiliateInvitations.id, invite.id));
      return { affiliateId: invite.id };
    });
  }
  async program(userId: string) {
    const [row] = await this.access
      .get()
      .select({
        agreementVersion: affiliateTerms.version,
        agreement: affiliateTerms.agreement,
        disclosure: affiliateTerms.disclosure,
        rateBps: affiliateTerms.rateBps,
        holdDays: affiliateTerms.holdDays,
        attributionWindowDays: affiliateTerms.windowDays,
        referralCode: affiliateMembers.code,
        complimentaryLicenseId: currentComplimentaryLicense(
          affiliateMembers.complimentaryLicenseId,
        ),
      })
      .from(affiliateMembers)
      .innerJoin(
        affiliateTerms,
        eq(affiliateTerms.version, affiliateMembers.version),
      )
      .where(eq(affiliateMembers.userId, userId));
    if (!row) throw new NotFoundException();
    return row;
  }

  async exchange(code: string, address: string) {
    return (await this.exchangeCookie(code, address))?.token ?? null;
  }
  async exchangeCookie(code: string, address: string) {
    return this.access.get().transaction(async (tx) => {
      const scope = referralHash(
        this.config.licenseKeyHmacPepper,
        "rate:" + address,
      );
      const admitted =
        await tx.execute(sql`insert into stripe_checkout_limits(scope,window_start,attempts) values(${scope},statement_timestamp(),1)
        on conflict(scope) do update set attempts=case when stripe_checkout_limits.window_start<=statement_timestamp()-interval '1 minute' then 1 else stripe_checkout_limits.attempts+1 end,
        window_start=case when stripe_checkout_limits.window_start<=statement_timestamp()-interval '1 minute' then statement_timestamp() else stripe_checkout_limits.window_start end
        where stripe_checkout_limits.attempts<20 or stripe_checkout_limits.window_start<=statement_timestamp()-interval '1 minute' returning scope`);
      if (!admitted.rowCount)
        throw new HttpException("referral_rate_limited", 429);
      await tx.execute(
        sql`delete from stripe_checkout_limits where scope in (select scope from stripe_checkout_limits where window_start<statement_timestamp()-interval '2 minutes' limit 16 for update skip locked)`,
      );
      const token = issueToken();
      const result = await tx.execute<{
        affiliate_id: string;
        max_age: number;
      }>(sql`insert into affiliate_tokens(affiliate_id,token_hash,issued_at,expires_at)
        select m.id,${referralHash(this.config.licenseKeyHmacPepper, token)},statement_timestamp(),statement_timestamp()+make_interval(days=>t.window_days)
        from affiliate_members m ${active} join affiliate_terms t on t.version=m.version where m.code=${code} for share of m,profile
        returning affiliate_id, round(extract(epoch from(expires_at-issued_at)))::int as max_age`);
      if (!result.rowCount) return null;
      await tx.execute(sql`insert into affiliate_clicks(affiliate_id,day,count) values(${result.rows[0]!.affiliate_id},(now() at time zone 'UTC')::date::text,1)
        on conflict(affiliate_id,day) do update set count=least(2147483647::bigint,affiliate_clicks.count::bigint+1)`);
      await tx.execute(
        sql`delete from affiliate_clicks where day<((now() at time zone 'UTC')::date-30)::text`,
      );
      await tx.execute(sql`delete from affiliate_tokens where id in (select t.id from affiliate_tokens t where expires_at<now()
        and not exists(select 1 from stripe_purchase_intents i where i.attribution_id=t.id and (i.purchase_id is null or exists(select 1 from affiliate_settlement_jobs j where j.intent_id=i.id and j.sale and j.processed_at is null)))
        limit 32 for update skip locked)`);
      return { token, maxAge: result.rows[0]!.max_age * 1000 };
    });
  }
  async resolve(tx: DatabaseTransaction, token: string | undefined) {
    if (!token) return null;
    const result = await tx.execute<{
      id: string;
    }>(sql`select t.id from affiliate_tokens t join affiliate_members m on m.id=t.affiliate_id ${active}
      where t.token_hash=${referralHash(this.config.licenseKeyHmacPepper, token)} and t.expires_at>statement_timestamp() and t.revoked_at is null for share of t,m,profile`);
    if (!result.rowCount) this.logger.warn("Checkout referral was ineligible.");
    return result.rows[0]?.id ?? null;
  }

  async history(userId: string, page: Page): Promise<AffiliateHistory> {
    const db = this.access.get();
    return db.transaction(
      async (tx) => {
        const cursor = page.cursor
          ? sql`and (e.created_at,e.id)<(select c.created_at,c.id from affiliate_entries c where c.id=${page.cursor} and c.affiliate_id=m.id)`
          : sql``;
        const items = await tx.execute<{
          id: string;
          kind: "sale" | "payout" | "adjustment";
          occurred_at: string;
          currency: string;
          amount: string;
          status: "pending" | "approved" | "paid";
          paid_on: string | null;
          method: string | null;
        }>(sql`select e.id,case e.kind when 'earned' then 'sale' when 'payout' then 'payout' else 'adjustment' end as kind,
        e.created_at as occurred_at,e.currency,e.amount::text,e.paid_on::text,e.payout_method as method,${entryState} as status ${entryJoins} join affiliate_members m on m.id=e.affiliate_id
        where m.user_id=${userId} ${cursor} order by e.created_at desc,e.id desc limit ${page.limit + 1}`);
        const balances = await tx.execute<{
          currency: string;
          pending: string;
          approved: string;
          paid: string;
        }>(sql`select e.currency,
        coalesce(sum(e.amount) filter(where e.kind<>'payout' and approval.entry_id is null),0)::text as pending,
        coalesce(sum(e.amount) filter(where approval.entry_id is not null and allocation.entry_id is null),0)::text as approved,
        coalesce(sum(-e.amount) filter(where e.kind='payout'),0)::text as paid
        ${entryJoins} join affiliate_members m on m.id=e.affiliate_id where m.user_id=${userId} group by e.currency order by e.currency`);
        const visible = items.rows.slice(0, page.limit);
        return {
          items: visible.map((r) => ({
            id: r.id,
            kind: r.kind,
            occurredAt: new Date(r.occurred_at).toISOString(),
            currency: r.currency,
            amountMinor: exactInteger(r.amount),
            status: r.status,
            ...(r.paid_on && r.method
              ? { paidOn: r.paid_on, method: r.method }
              : {}),
          })),
          nextCursor:
            items.rows.length > page.limit ? visible.at(-1)!.id : null,
          balances: balances.rows.map((r) => ({
            currency: r.currency,
            pendingMinor: exactInteger(r.pending),
            approvedMinor: exactInteger(r.approved),
            paidMinor: exactInteger(r.paid),
          })),
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async reconcile(tx: DatabaseTransaction, s: SettledReferral) {
    // Serialize accounting without holding a buyer's purchase or intent row lock.
    // Later adjustments continue using the immutable sale snapshot.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${s.purchaseId},72))`,
    );
    let sale = (
      await tx.execute<SaleSnapshot>(
        sql`select * from affiliate_sales where purchase_id=${s.purchaseId}`,
      )
    ).rows[0];
    if (!sale) {
      if (s.total === 0) return;
      if (s.newPurchase === false || (!s.attributionId && !s.couponIds.length))
        return;
      const exponent = currencyExponent(s.currency);
      if (exponent === undefined) {
        this.logger.warn("Unsupported affiliate settlement currency.");
        return;
      }
      await tx.execute(
        sql`select pg_advisory_xact_lock_shared(hashtext('carvd-affiliate-eligibility'))`,
      );
      const coupon = s.couponIds.length === 1 ? s.couponIds[0] : null;
      // Wait for any in-flight identity/role mutation. Evaluate its committed history
      // in the following statement, which obtains a fresh READ COMMITTED snapshot.
      await tx.execute(sql`select m.id from affiliate_members m where m.id in (
        select affiliate_id from affiliate_tokens where id=${s.attributionId}
        union select affiliate_id from affiliate_coupons where coupon=${coupon ?? null}
      ) order by m.id for update`);
      const candidate = await tx.execute<{
        id: string;
        evidence: string;
        version: string;
        details: Record<string, string>;
      }>(sql`select m.id,accepted.version,case when r.id is not null then 'click' else 'coupon' end as evidence,
        case when r.id is not null then jsonb_build_object('tokenId',r.id,'issuedAt',r.issued_at,'expiresAt',r.expires_at)
          else jsonb_build_object('couponId',c.coupon,'boundAt',c.bound_at) end as details
        from affiliate_members m join purchases p on p.id=${s.purchaseId}
        join lateral (select a.version from affiliate_acceptances a where a.affiliate_id=m.id and a.accepted_at<=p.purchased_at order by a.accepted_at desc limit 1) accepted on true
        join affiliate_terms agreement on agreement.version=accepted.version
        join lateral (select h.active from affiliate_eligibility h where h.affiliate_id=m.id and h.effective_at<=p.purchased_at order by h.effective_at desc,h.sequence desc limit 1) historic on historic.active
        left join affiliate_tokens r on r.affiliate_id=m.id and r.id=${s.attributionId} and r.issued_at<=p.purchased_at
          and r.issued_at+make_interval(days=>agreement.window_days)>=p.purchased_at+interval '1 second'
          and r.expires_at>=p.purchased_at+interval '1 second' and (r.revoked_at is null or r.revoked_at>=p.purchased_at+interval '1 second')
        left join affiliate_coupons c on c.affiliate_id=m.id and c.coupon=${coupon ?? null} and c.bound_at<=p.purchased_at where (r.id is not null or c.coupon is not null)
        and not exists(select 1 from affiliate_eligibility h where h.affiliate_id=m.id and not h.active and h.effective_at>p.purchased_at and h.effective_at<p.purchased_at+interval '1 second')
        and not exists(select 1 from affiliate_acceptances a where a.affiliate_id=m.id and a.accepted_at>p.purchased_at and a.accepted_at<p.purchased_at+interval '1 second')
        order by (r.id is not null) desc limit 1 for update of m`);
      const member = candidate.rows[0];
      if (!member) return;
      // Treat any matching identity during the signed timestamp's whole second as self.
      // Historical observations without comparable evidence remain available for review.
      const identity = await tx.execute<{
        digest: string;
        customer_id: string | null;
        baseline: boolean;
      }>(sql`with cutoff as (
          select purchased_at as start_at,purchased_at+interval '1 second' as end_at from purchases where id=${s.purchaseId}
        ), identities as (
          (select h.sealed_digest,h.customer_id,true as baseline from affiliate_identity_history h,cutoff c where h.affiliate_id=${member.id} and h.effective_at<=c.start_at order by h.effective_at desc,h.sequence desc limit 1)
          union all select h.sealed_digest,h.customer_id,false from affiliate_identity_history h,cutoff c where h.affiliate_id=${member.id} and h.effective_at>c.start_at and h.effective_at<c.end_at
        ) select affiliate_open_identity_digest(sealed_digest) as digest,customer_id,baseline from identities`);
      const self =
        !s.buyerTag ||
        !s.buyerCustomerId ||
        !identity.rows.some((row) => row.baseline) ||
        identity.rows.some(
          (row) =>
            row.customer_id === s.buyerCustomerId ||
            settlementIdentityHmac(
              this.config.licenseKeyHmacPepper,
              row.digest,
            ) === s.buyerTag,
        );
      sale = (
        await tx.execute<SaleSnapshot>(sql`insert into affiliate_sales(purchase_id,affiliate_id,version,rate_bps,window_days,hold_days,basis,currency,exponent,net,total,evidence,evidence_details,eligibility,matures_at)
        select p.id,m.id,t.version,t.rate_bps,t.window_days,t.hold_days,t.basis,${s.currency.toUpperCase()},${exponent},${s.net},${s.total},${member.evidence},${JSON.stringify(member.details)}::jsonb,${self ? "self_review" : "eligible"},
        p.purchased_at+make_interval(days=>t.hold_days) from affiliate_members m join purchases p on p.id=${s.purchaseId}
        join affiliate_terms t on t.version=${member.version} where m.id=${member.id} returning *`)
      ).rows[0];
      if (!sale || self) return;
    } else {
      await tx.execute(
        sql`select id from affiliate_members where id=${sale.affiliate_id} for update`,
      );
    }
    if (sale.eligibility !== "eligible") {
      const accepted = await tx.execute(
        sql`select 1 from affiliate_reviews where purchase_id=${s.purchaseId} and decision='approve'`,
      );
      if (!accepted.rowCount) return;
    }
    const earned = commissionDue(
      BigInt(sale.net),
      BigInt(sale.total),
      0n,
      sale.rate_bps,
      sale.currency,
    );
    if (earned > 0n)
      await tx
        .insert(affiliateEntries)
        .values({
          affiliateId: sale.affiliate_id,
          purchaseId: s.purchaseId,
          kind: "earned",
          source: s.source,
          currency: sale.currency,
          amount: earned,
          maturesAt: new Date(sale.matures_at),
        })
        .onConflictDoNothing();
    const current = (
      await tx.execute<{
        balance: string;
        approved: boolean;
      }>(sql`select coalesce(sum(e.amount),0)::text as balance,
      coalesce(bool_or(a.entry_id is not null and e.kind='earned'),false) as approved from affiliate_entries e left join affiliate_approvals a on a.entry_id=e.id where e.purchase_id=${s.purchaseId}`)
    ).rows[0]!;
    const due = s.disputed
      ? 0n
      : commissionDue(
          BigInt(sale.net),
          BigInt(sale.total),
          BigInt(s.refunded),
          sale.rate_bps,
          sale.currency,
        );
    const delta = due - BigInt(current.balance);
    if (!delta) return;
    const [row] = await tx
      .insert(affiliateEntries)
      .values({
        affiliateId: sale.affiliate_id,
        purchaseId: s.purchaseId,
        kind: "refund_adjustment",
        source: s.source,
        currency: sale.currency,
        amount: delta,
        maturesAt: new Date(sale.matures_at),
      })
      .returning();
    if (current.approved)
      await tx.execute(
        sql`insert into affiliate_approvals(entry_id) values(${row!.id})`,
      );
  }

  /** A single intent is ordered even when separate workers claim different events.
   * The initial sale precedes adjustments observed before its paid webhook. */
  async processIntent(intentId: string) {
    return this.access.get().transaction(async (tx) => {
      await tx.execute(sql`set local lock_timeout='500ms'`);
      const claimed = await tx.execute<{ owned: boolean }>(
        sql`select pg_try_advisory_xact_lock(hashtextextended(${intentId},73)) as owned`,
      );
      if (!claimed.rows[0]!.owned) return { processed: 0, failed: 0 };
      const [intent] = await tx
        .select()
        .from(stripePurchaseIntents)
        .where(eq(stripePurchaseIntents.id, intentId));
      if (!intent?.purchaseId) return { processed: 0, failed: 0 };
      // A Stripe timestamp identifies a whole second. A change later in that same
      // second can still disqualify the referral; leave the durable job pending.
      const elapsed = await tx.execute(
        sql`select 1 from purchases where id=${intent.purchaseId} and purchased_at+interval '1 second'<=clock_timestamp()`,
      );
      if (!elapsed.rowCount) return { processed: 0, failed: 0 };
      const rows = await tx.execute<{
        sequence: string;
        sale: boolean;
        buyer_tag: string | null;
        buyer_customer_id: string | null;
        coupons: string[];
        refunded: number;
        disputed: boolean;
        source: AffiliateSource;
      }>(
        sql`select * from affiliate_settlement_jobs where intent_id=${intentId} and processed_at is null order by sale desc,sequence limit 25 for update`,
      );
      let processed = 0;
      for (const job of rows.rows) {
        try {
          await tx.transaction(async (stage) => {
            await this.reconcile(stage, {
              purchaseId: intent.purchaseId!,
              newPurchase: job.sale,
              buyerTag: job.buyer_tag,
              buyerCustomerId: job.buyer_customer_id,
              attributionId: intent.attributionId,
              couponIds: job.coupons,
              currency: intent.currency!,
              net: intent.netAmount!,
              total: intent.totalAmount!,
              refunded: job.refunded,
              disputed: job.disputed,
              source: job.source,
            });
            await stage
              .update(affiliateSettlementJobs)
              .set({ processedAt: new Date() })
              .where(
                eq(affiliateSettlementJobs.sequence, BigInt(job.sequence)),
              );
          });
          processed++;
        } catch {
          await tx.execute(
            sql`update affiliate_settlement_jobs set last_attempt_at=clock_timestamp() where intent_id=${intentId} and processed_at is null`,
          );
          this.logger.warn("Affiliate accounting remains queued.");
          return { processed, failed: 1 };
        }
      }
      return { processed, failed: 0 };
    });
  }
  async retryPending() {
    const due = await this.access.get().execute<{
      id: string;
    }>(sql`select i.id from stripe_purchase_intents i join purchases p on p.id=i.purchase_id join affiliate_settlement_jobs j on j.intent_id=i.id where p.purchased_at+interval '1 second'<=clock_timestamp() and j.processed_at is null group by i.id order by max(j.last_attempt_at) nulls first,min(j.sequence) limit 10`);
    const totals = { processed: 0, failed: 0 };
    for (const { id } of due.rows) {
      try {
        const result = await this.processIntent(id);
        totals.processed += result.processed;
        totals.failed += result.failed;
      } catch {
        this.logger.warn("Affiliate reconciliation attempt interrupted.");
        totals.failed++;
      }
    }
    return totals;
  }
  async members(page: Page) {
    const cursor = page.cursor ? sql`where m.id>${page.cursor}` : sql``;
    const result = await this.access.get().execute<{
      id: string;
      code: string | null;
      suspended: boolean;
      version: string;
    }>(sql`select m.id,m.code,p.suspended,m.version from affiliate_members m join app_profiles p on p.user_id=m.user_id
      ${cursor} order by m.id limit ${page.limit + 1}`);
    const items = result.rows.slice(0, page.limit);
    return {
      items,
      nextCursor: result.rows.length > page.limit ? items.at(-1)!.id : null,
    };
  }
  async review(id: string, page: Page) {
    const [record] = await this.access
      .get()
      .select({ member: affiliateMembers, suspended: appProfiles.suspended })
      .from(affiliateMembers)
      .innerJoin(appProfiles, eq(appProfiles.userId, affiliateMembers.userId))
      .where(eq(affiliateMembers.id, id));
    if (!record) throw new NotFoundException();
    const { member, suspended } = record;
    const flags = await this.access.get().execute<{
      purchase_id: string;
      currency: string;
      customer_id: string;
    }>(sql`select purchase_id,currency,p.customer_id from affiliate_sales join purchases p on p.id=purchase_id where affiliate_id=${id} and eligibility='self_review' and not exists(select 1 from affiliate_reviews r where r.purchase_id=affiliate_sales.purchase_id) order by purchase_id limit 100`);
    const [account] = await this.access
      .get()
      .select()
      .from(customerAccounts)
      .where(eq(customerAccounts.userId, member.userId));
    const history = await this.history(member.userId, page);
    const ids = history.items.map((i) => sql`${i.id}::uuid`);
    const ledger = ids.length
      ? (
          await this.access.get().execute<{
            id: string;
            kind: string;
            purchase_id: string | null;
            source: AffiliateSource | null;
            attribution:
              | (Record<string, unknown> & {
                  currency: string;
                  netCharge: string;
                  totalCharge: string;
                })
              | null;
            reason: string | null;
            reference: string | null;
            paid_on: string | null;
            method: string | null;
            matures_at: string;
          }>(sql`select e.id,e.kind,e.purchase_id,e.source,e.reason,e.reference,e.paid_on::text,e.payout_method as method,e.matures_at,
              (select jsonb_build_object('version',a.version,'evidence',a.evidence,'details',a.evidence_details,'eligibility',a.eligibility,'rateBps',a.rate_bps,'basis',a.basis,'currency',a.currency,'netCharge',a.net::text,'totalCharge',a.total::text,'windowDays',a.window_days,'holdDays',a.hold_days) from affiliate_sales a where a.purchase_id=e.purchase_id) as attribution from affiliate_entries e where e.affiliate_id=${id} and id in (${sql.join(ids, sql`,`)}) order by created_at desc,id desc`)
        ).rows
      : [];
    const reservations = await this.access.get().execute<{
      id: string;
      currency: string;
      amount: string;
      entry_ids: string[];
    }>(sql`select b.id,b.currency,b.amount::text,array(select entry_id from affiliate_payout_selection where batch_id=b.id order by entry_id) as entry_ids from affiliate_payout_batches b where b.affiliate_id=${id} and b.state='reserved' order by b.currency`);
    return {
      ...history,
      suspended,
      balances: history.balances.map((balance) => ({
        ...balance,
        minorUnitDigits: currencyExponent(balance.currency),
      })),
      reservedBatches: reservations.rows.map((b) => ({
        batchId: b.id,
        currency: b.currency,
        amountMinor: b.amount,
        entryIds: b.entry_ids,
      })),
      ledger: ledger.map((r, i) => ({
        ...history.items[i]!,
        kind: r.kind,
        purchaseId: r.purchase_id,
        source: r.source,
        attribution: r.attribution ? attributionAmounts(r.attribution) : null,
        reason: r.reason,
        reference: r.reference,
        paidOn: r.paid_on,
        method: r.method,
        maturesAt: new Date(r.matures_at).toISOString(),
      })),
      offeredVersion: member.offeredVersion,
      program: await this.program(member.userId),
      note: member.note,
      customerId: account?.customerId ?? null,
      selfReferralReviews: flags.rows.map((r) => ({
        purchaseId: r.purchase_id,
        customerId: r.customer_id,
        currency: r.currency,
      })),
    };
  }

  async command(
    ctx: AdminCommandContext,
    id: string,
    action: AffiliateAction,
    data: Record<string, string>,
  ) {
    const inputHash = createHash("sha256")
      .update(
        JSON.stringify(
          Object.entries(data).sort(([a], [b]) => a.localeCompare(b)),
        ),
      )
      .digest("hex");
    const resultId = await this.admin.withAudit(
      { ...ctx, targetId: id, action: `affiliate.${action}`, inputHash },
      async (tx) => {
        if (action === "review")
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${data.purchaseId!},72))`,
          );
        if (["code", "suspend", "terms", "coupon"].includes(action))
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtext('carvd-affiliate-eligibility'))`,
          );
        if (action === "complimentary" || action === "reserve")
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtext('carvd-commerce'))`,
          );
        const [member] = await tx
          .select()
          .from(affiliateMembers)
          .where(eq(affiliateMembers.id, id))
          .for("update");
        if (!member) throw new NotFoundException();
        switch (action) {
          case "review":
            return this.reviewSelfReferral(tx, id, data);
          case "code": {
            if (!["revoke", "generate"].includes(data.operation ?? ""))
              throw new BadRequestException();
            await tx.execute(
              sql`update affiliate_tokens set revoked_at=clock_timestamp() where affiliate_id=${id} and revoked_at is null`,
            );
            await tx
              .update(affiliateMembers)
              .set({
                code:
                  data.operation === "generate"
                    ? randomBytes(12).toString("hex")
                    : null,
              })
              .where(eq(affiliateMembers.id, id));
            return id;
          }
          case "note": {
            if (
              ![
                "clear",
                "disclosure_follow_up",
                "agreement_follow_up",
                "payout_follow_up",
              ].includes(data.note ?? "")
            )
              throw new BadRequestException();
            await tx
              .update(affiliateMembers)
              .set({ note: data.note === "clear" ? null : data.note })
              .where(eq(affiliateMembers.id, id));
            return id;
          }
          case "terms":
            return this.offerTerms(tx, member, data);
          case "suspend": {
            if (!["active", "suspended"].includes(data.status ?? ""))
              throw new BadRequestException();
            const suspended = data.status === "suspended";
            const changed = await tx.execute(
              sql`update app_profiles set suspended=${suspended} where user_id=${member.userId} and role='affiliate' returning user_id`,
            );
            if (!changed.rowCount) throw new ConflictException();
            if (suspended)
              await tx.execute(
                sql`update affiliate_tokens set revoked_at=clock_timestamp() where affiliate_id=${id} and revoked_at is null`,
              );
            return id;
          }
          case "coupon": {
            if (!/^[a-zA-Z0-9_-]{1,80}$/.test(data.coupon ?? ""))
              throw new BadRequestException();
            const bound = await tx.execute(
              sql`insert into affiliate_coupons(coupon,affiliate_id,bound_at) values(${data.coupon!},${id},clock_timestamp()) on conflict(coupon) do update set affiliate_id=excluded.affiliate_id where affiliate_coupons.affiliate_id=excluded.affiliate_id returning affiliate_id`,
            );
            if (!bound.rowCount) throw new ConflictException();
            return id;
          }
          case "complimentary":
            return this.grantComplimentaryLicense(tx, member, data);
        }
        return this.recordCommissionCommand(tx, id, action, data);
      },
    );
    // An idempotent replay can return an older, immutable issuance receipt.
    if (action === "complimentary")
      return {
        resultId: await resolveComplimentaryLicense(
          this.access.get(),
          resultId,
        ),
      };
    return { resultId };
  }

  private async reviewSelfReferral(
    tx: DatabaseTransaction,
    id: string,
    data: Record<string, string>,
  ) {
    if (!["approve", "decline"].includes(data.decision ?? ""))
      throw new BadRequestException();
    const decision =
      await tx.execute(sql`insert into affiliate_reviews(purchase_id,decision) select purchase_id,${data.decision!} from affiliate_sales where purchase_id=${data.purchaseId!} and affiliate_id=${id} and eligibility='self_review'
            on conflict do nothing returning purchase_id`);
    if (!decision.rowCount) throw new ConflictException();
    if (data.decision === "approve") {
      const row = (
        await tx.execute<{
          currency: string;
          net: number;
          total: number;
          refunded: number;
          disputed: boolean;
        }>(sql`select i.currency,i.net_amount as net,i.total_amount as total,i.refunded_amount as refunded,
              exists(select 1 from stripe_disputes d where d.intent_id=i.id and d.state in ('open','lost')) as disputed from stripe_purchase_intents i where i.purchase_id=${data.purchaseId!}`)
      ).rows[0];
      if (!row) throw new ConflictException();
      const sources = await tx.execute<{
        sale: boolean;
        source: AffiliateSource;
        refunded: number;
        disputed: boolean;
      }>(
        sql`select j.sale,j.source,j.refunded,j.disputed from affiliate_settlement_jobs j join stripe_purchase_intents i on i.id=j.intent_id where i.purchase_id=${data.purchaseId!} and j.processed_at is not null order by j.sale desc,j.sequence`,
      );
      // Historical 0012 records predate the observation queue. Mark their reviewed correction explicitly.
      const observations = sources.rowCount
        ? sources.rows
        : [
            {
              ...row,
              source: {
                category: "review" as const,
                resource: data.purchaseId!,
              },
            },
          ];
      for (const observation of observations)
        await this.reconcile(tx, {
          ...row,
          refunded: observation.refunded,
          disputed: observation.disputed,
          source: observation.source,
          purchaseId: data.purchaseId!,
          attributionId: null,
          couponIds: [],
          newPurchase: false,
        });
    }
    return data.purchaseId!;
  }

  private async offerTerms(
    tx: DatabaseTransaction,
    member: Member,
    data: Record<string, string>,
  ) {
    const id = member.id;
    const rate = Number(data.rateBps),
      days = Number(data.windowDays);
    if (
      !Number.isInteger(rate) ||
      rate < 1 ||
      rate > 10000 ||
      !Number.isInteger(days) ||
      days < 1 ||
      days > 365
    )
      throw new BadRequestException();
    const version = randomUUID();
    const [terms] = await tx
      .select()
      .from(affiliateTerms)
      .where(eq(affiliateTerms.version, member.version));
    await tx.insert(affiliateTerms).values({
      ...terms!,
      version,
      rateBps: rate,
      windowDays: days,
      agreement: `Earn ${rate / 100}% of eligible settled product revenue after discounts, excluding tax. The last eligible click lasts ${days} days. Refunds and disputes adjust commissions. Earnings mature after ${terms!.holdDays} days and approved balances are paid manually each month. Self-referrals require review.`,
    });
    await tx
      .update(affiliateMembers)
      .set({ offeredVersion: version })
      .where(eq(affiliateMembers.id, id));
    await tx
      .update(affiliateInvitations)
      .set({ claimHash: this.claimHash(this.claimToken(id, version)) })
      .where(eq(affiliateInvitations.id, id));
    return version;
  }

  private async grantComplimentaryLicense(
    tx: DatabaseTransaction,
    member: Member,
    data: Record<string, string>,
  ) {
    const id = member.id;
    if (member.complimentaryLicenseId)
      return resolveComplimentaryLicense(tx, member.complimentaryLicenseId);
    const [owner] = await tx
      .select()
      .from(authUsers)
      .where(
        and(eq(authUsers.id, member.userId), eq(authUsers.emailVerified, true)),
      )
      .for("share");
    if (!owner) throw new ConflictException();
    const emailHash = this.emailHash(owner.email);
    const [account] = await tx
      .select()
      .from(customerAccounts)
      .where(eq(customerAccounts.userId, owner.id));
    if (data.createCustomer && data.customerId) throw new BadRequestException();
    if (account && data.customerId && data.customerId !== account.customerId)
      throw new ConflictException();
    let customerId = account?.customerId;
    if (!customerId) {
      if (data.customerId) {
        const [selected] = await tx
          .select()
          .from(customers)
          .where(
            and(
              eq(customers.id, data.customerId),
              eq(customers.emailHash, emailHash),
            ),
          )
          .for("share");
        if (!selected) throw new ConflictException();
        customerId = selected.id;
      } else {
        if (data.createCustomer !== "true") throw new ConflictException();
        const matching = await tx
          .select({ id: customers.id })
          .from(customers)
          .where(eq(customers.emailHash, emailHash))
          .limit(1);
        if (matching.length) throw new ConflictException();
        const [created] = await tx
          .insert(customers)
          .values({ emailHash, displayName: "Affiliate" })
          .returning();
        customerId = created!.id;
      }
      const linked = await tx
        .insert(customerAccounts)
        .values({ userId: owner.id, customerId })
        .onConflictDoNothing()
        .returning();
      if (!linked.length) throw new ConflictException();
    }
    const [recipient] = await tx
      .select()
      .from(customers)
      .where(eq(customers.id, customerId))
      .for("share");
    if (recipient?.emailHash !== emailHash) throw new ConflictException();
    await this.recovery.store(tx, "customer", customerId, owner.email);
    const licenseId = await this.admin.issueManualLicense(tx, customerId, 3);
    await tx
      .update(affiliateMembers)
      .set({ complimentaryLicenseId: licenseId })
      .where(eq(affiliateMembers.id, id));
    await tx
      .insert(deliveryOutbox)
      .values({ licenseId, recipientHash: emailHash });
    return licenseId;
  }

  private async recordCommissionCommand(
    tx: DatabaseTransaction,
    id: string,
    action: "approve" | "adjust" | "payout" | "reserve" | "abandon",
    data: Record<string, string>,
  ) {
    const currency = data.currency ?? "";
    if (
      !/^[A-Z]{3}$/.test(currency) ||
      currencyExponent(currency) === undefined
    )
      throw new BadRequestException();
    if (action === "adjust") {
      if (
        !/^-?[1-9]\d{0,14}$/.test(data.amountMinor ?? "") ||
        !reasons.includes(data.reason ?? "")
      )
        throw new BadRequestException();
      const adjustmentId = randomUUID();
      const [entry] = await tx
        .insert(affiliateEntries)
        .values({
          affiliateId: id,
          id: adjustmentId,
          kind: "manual_adjustment",
          source: { category: "manual_adjustment", resource: adjustmentId },
          currency,
          amount: BigInt(data.amountMinor!),
          reason: data.reason!,
          maturesAt: new Date(),
        })
        .returning();
      return entry!.id;
    }
    if (action === "approve") {
      const approved =
        await tx.execute(sql`insert into affiliate_approvals(entry_id) select e.id from affiliate_entries e
          where e.affiliate_id=${id} and e.currency=${currency} and e.kind<>'payout' and e.matures_at<=statement_timestamp()
          on conflict do nothing returning entry_id`);
      if (!approved.rowCount) throw new ConflictException();
      return id;
    }
    if (action === "reserve") {
      if (!/^[1-9]\d{0,18}$/.test(data.expectedMinor ?? ""))
        throw new BadRequestException();
      // Serialize this check with Stripe receipt commits. A previously sealed batch
      // remains recordable; each new selection requires up-to-date corrections.
      const pending =
        await tx.execute(sql`select 1 from affiliate_settlement_jobs j
        join stripe_purchase_intents i on i.id=j.intent_id
        left join affiliate_sales s on s.purchase_id=i.purchase_id
        where upper(i.currency)=${currency} and not j.sale and j.processed_at is null and (
          s.affiliate_id=${id} or (s.purchase_id is null and exists (
            select 1 from affiliate_settlement_jobs initial where initial.intent_id=i.id and initial.sale and initial.processed_at is null and (
              exists(select 1 from affiliate_tokens t where t.id=i.attribution_id and t.affiliate_id=${id}) or
              exists(select 1 from affiliate_coupons c where c.affiliate_id=${id} and initial.coupons=jsonb_build_array(c.coupon))
            )
          ))
        ) limit 1`);
      if (pending.rowCount)
        throw new ConflictException("affiliate_reconciliation_pending");
      const available = sql`select e.id,e.amount ${entryJoins} where e.affiliate_id=${id} and e.currency=${currency} and approval.entry_id is not null and allocation.entry_id is null`;
      const batch = await tx.execute<{
        id: string;
      }>(sql`insert into affiliate_payout_batches(affiliate_id,currency,amount)
        select ${id},${currency},sum(amount) from (${available}) a having sum(amount)=${data.expectedMinor!}::numeric on conflict do nothing returning id`);
      if (!batch.rowCount) throw new ConflictException();
      const batchId = batch.rows[0]!.id;
      await tx.execute(
        sql`insert into affiliate_payout_selection(batch_id,entry_id) select ${batchId},id from (${available}) a`,
      );
      await tx.execute(
        sql`update affiliate_payout_batches set state='reserved' where id=${batchId}`,
      );
      return batchId;
    }
    if (
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(data.batchId ?? "")
    )
      throw new BadRequestException();
    const reservation = (
      await tx.execute<{
        id: string;
        amount: string;
        state: string;
        payout_id: string | null;
      }>(
        sql`select * from affiliate_payout_batches where id=${data.batchId!} and affiliate_id=${id} and currency=${currency} for update`,
      )
    ).rows[0];
    if (!reservation) throw new ConflictException();
    if (action === "abandon") {
      if (reservation.state === "recorded") throw new ConflictException();
      if (reservation.state === "reserved")
        await tx.execute(
          sql`update affiliate_payout_batches set state='abandoned' where id=${reservation.id}`,
        );
      return reservation.id;
    }
    if (
      action !== "payout" ||
      !/^[1-9]\d{0,18}$/.test(data.expectedMinor ?? "") ||
      !/^batch-[a-zA-Z0-9_-]{1,48}$/.test(data.reference ?? "")
    )
      throw new BadRequestException();
    const paidOn = data.paidOn ?? "",
      parsed = new Date(paidOn + "T00:00:00Z");
    if (
      !["bank_transfer", "check", "payment_service", "other"].includes(
        data.method ?? "",
      ) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(paidOn) ||
      !Number.isFinite(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== paidOn ||
      paidOn > new Date().toISOString().slice(0, 10)
    )
      throw new BadRequestException();
    if (
      reservation.state === "abandoned" ||
      reservation.amount !== data.expectedMinor
    )
      throw new ConflictException();
    if (reservation.state === "recorded") {
      const existing = await tx.execute(
        sql`select id from affiliate_entries where id=${reservation.payout_id} and reference=${data.reference!} and paid_on=${paidOn}::date and payout_method=${data.method!}`,
      );
      if (!existing.rowCount) throw new ConflictException();
      return reservation.payout_id!;
    }
    const payout = await tx
      .insert(affiliateEntries)
      .values({
        affiliateId: id,
        kind: "payout",
        currency,
        amount: -BigInt(reservation.amount),
        reference: data.reference!,
        payoutMethod: data.method!,
        paidOn,
        maturesAt: new Date(),
        source: { category: "payout", resource: reservation.id },
      })
      .onConflictDoNothing()
      .returning({ id: affiliateEntries.id });
    if (!payout[0]) throw new ConflictException();
    const payoutId = payout[0].id;
    await tx.execute(
      sql`insert into affiliate_allocations(entry_id,payout_id) select entry_id,${payoutId} from affiliate_payout_selection where batch_id=${reservation.id}`,
    );
    await tx.execute(
      sql`update affiliate_payout_batches set state='recorded',payout_id=${payoutId} where id=${reservation.id}`,
    );
    return payoutId;
  }
}
