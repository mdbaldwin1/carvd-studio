import { HttpException, HttpStatus } from "@nestjs/common";
import { sql } from "drizzle-orm";
import type { DatabaseTransaction } from "../database/database.provider";
import type { AuditService } from "./audit.service";

const actorLimit = 12;
const targetLimit = 3;
const targetLimitedActions = new Set([
  "license.reveal",
  "customer.reveal-email",
  "license.resend",
  "license.issue",
  "affiliate.invite",
]);

export async function admitAdminCommand(
  tx: DatabaseTransaction,
  receipt: ReturnType<AuditService["prepare"]>,
) {
  const { actorId, action } = receipt;
  // The invitation target ID varies per idempotency key. Its redacted payload identifies the recipient.
  const targetScope = targetLimitedActions.has(action)
    ? action === "affiliate.invite"
      ? receipt.payloadHash
      : receipt.targetId
    : null;
  const lock = (scope: string[]) =>
    tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(scope)},1))`,
    );
  await lock(["admin-actor", action, actorId]);
  if (targetScope) await lock(["admin-target", action, targetScope]);

  // This statement gets a fresh database clock and READ COMMITTED snapshot after any competing commit.
  const since = sql`statement_timestamp() - interval '1 minute'`;
  const targetCapacity = targetScope
    ? sql`and (
        select count(*) from admin_command_attempts
        where action = ${action} and target_scope = ${targetScope} and attempted_at > ${since}
      ) < ${targetLimit}`
    : sql``;
  const admitted = await tx.execute(sql`
    insert into admin_command_attempts(actor_id, action, target_scope)
    select ${actorId}, ${action}, ${targetScope}::text
    where (
      select count(*) from admin_command_attempts
      where actor_id = ${actorId} and action = ${action} and attempted_at > ${since}
    ) < ${actorLimit}
    ${targetCapacity}
    returning id
  `);
  if (!admitted.rowCount)
    throw new HttpException("admin_rate_limited", HttpStatus.TOO_MANY_REQUESTS);

  // Expire inactive scopes as well as the caller's. Bounded cleanup keeps each admission cheap.
  await tx.execute(sql`delete from admin_command_attempts where id in (
    select id from admin_command_attempts where attempted_at<=${since}
    order by attempted_at limit 32 for update skip locked
  )`);
}
