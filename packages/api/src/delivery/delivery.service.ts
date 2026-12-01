import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Configuration } from "../config/configuration";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { DeliveryMail, Undeliverable } from "./delivery-mail";
import {
  DRIZZLE_DATABASE,
  type DatabaseAccess,
  type DatabaseTransaction,
} from "../database/database.provider";
import { customers, licenses, deliveryOutbox } from "../database/schema";
import { RecoveryRepository } from "../database/recovery.repository";

type Claim = {
  id: string;
  license_id: string;
  recipient_hash: string;
  lease_id: string;
  attempts: number;
  exhausted: boolean;
};
// A provider correction can restore the current key, including a manually issued successor.
const heldByStripe = sql<boolean>`${licenses.status}<>'active'
  and ${licenses.adminRevokedAt} is null and ${licenses.replacedByLicenseId} is null
  and exists (select 1 from entitlements e join purchases p on p.id=e.source_id
    where e.id=${licenses.entitlementId} and e.source_type='purchase'
      and e.status<>'active' and p.provider='stripe')`;

@Injectable()
export class DeliveryService {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly access: DatabaseAccess,
    @Inject(RecoveryRepository) private readonly recovery: RecoveryRepository,
    @Inject(DeliveryMail) private readonly mail: DeliveryMail,
    @Inject(Configuration) private readonly config: Configuration,
  ) {}
  async enqueueResend(tx: DatabaseTransaction, licenseId: string) {
    const [owner] = await tx
      .select({ emailHash: customers.emailHash, status: licenses.status })
      .from(licenses)
      .innerJoin(customers, eq(customers.id, licenses.customerId))
      .where(eq(licenses.id, licenseId));
    if (!owner) throw new NotFoundException();
    if (owner.status !== "active") throw new ConflictException();
    const [row] = await tx
      .insert(deliveryOutbox)
      .values({ licenseId, recipientHash: owner.emailHash })
      .returning({ id: deliveryOutbox.id });
    return row!.id;
  }
  async run() {
    try {
      void this.config.fieldEncryption;
      void this.config.licenseKeyHmacPepper;
    } catch {
      throw new ServiceUnavailableException();
    }
    const send = this.mail.prepare();
    const batch = await this.access.get().execute<Claim>(sql`
      with due as (select o.id, o.attempts=8 as exhausted from delivery_outbox o
        join licenses on licenses.id=o.license_id
        where o.status in ('pending','leased') and o.available_at<=now() and not (${heldByStripe})
        order by o.available_at,o.id limit 5 for update of o skip locked)
      update delivery_outbox o set status='leased',lease_id=${randomUUID()}::uuid,
        attempts=least(o.attempts+1,8),available_at=now()+interval '4 minutes'
      from due where o.id=due.id returning o.*,due.exhausted`);
    const counts = {
      claimed: batch.rowCount ?? 0,
      sent: 0,
      failed: 0,
      retry: 0,
      lost: 0,
    };
    await Promise.all(
      batch.rows.map(async (job) => {
        let status: "sent" | "failed" | "pending" = "failed";
        let messageId: string | null = null;
        let held = false;
        try {
          if (job.exhausted) throw new Undeliverable();
          const envelopes = await this.access.get().transaction(
            async (tx) => {
              const [owner] = await tx
                .select({
                  id: customers.id,
                  hash: customers.emailHash,
                  status: licenses.status,
                  held: heldByStripe,
                })
                .from(licenses)
                .innerJoin(customers, eq(customers.id, licenses.customerId))
                .where(eq(licenses.id, job.license_id));
              if (owner?.held) return null;
              if (
                !owner ||
                owner.hash !== job.recipient_hash ||
                owner.status !== "active"
              )
                throw new Undeliverable();
              const email = await this.recovery.prepareReveal(
                tx,
                "customer",
                owner.id,
              );
              const key = await this.recovery.prepareReveal(
                tx,
                "license",
                job.license_id,
              );
              if (!email || !key) throw new Undeliverable();
              return { email, key };
            },
            { isolationLevel: "repeatable read", accessMode: "read only" },
          );
          if (envelopes) {
            messageId = await send(
              job.id,
              envelopes.email().trim(),
              envelopes.key(),
            );
            status = "sent";
          } else {
            // A restriction committed after the claim. Release the lease and refund this attempt.
            held = true;
            status = "pending";
          }
        } catch (error) {
          if (!(error instanceof Undeliverable) && job.attempts < 8)
            status = "pending";
        }
        const result = await this.access.get()
          .execute(sql`update delivery_outbox set status=${status},lease_id=null,message_id=${messageId},
        finished_at=case when ${status}='pending' then null else now() end,
        attempts=${held ? job.attempts - 1 : job.attempts},
        available_at=now()+make_interval(secs=>${held ? 0 : 60 * 2 ** (job.attempts - 1)})
        where id=${job.id} and lease_id=${job.lease_id}`);
        counts[
          result.rowCount ? (status === "pending" ? "retry" : status) : "lost"
        ]++;
      }),
    );
    return counts;
  }
}
