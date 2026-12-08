import {
  ConflictException,
  NotFoundException,
  Inject,
  Injectable,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import {
  AuditService,
  type AdminCommandContext,
  type AuditCommand,
} from "../admin/audit.service";
import { admitAdminCommand } from "../admin/command-rate-limit";
import { LicenseKeyGenerator } from "../licensing/license-key-generator";
import { LicenseKeyService } from "../security/license-key.service";
import { isEntitlementActive } from "./contracts";
import {
  DRIZZLE_DATABASE,
  type Database,
  type DatabaseAccess,
} from "./database.provider";
import { RecoveryRepository } from "./recovery.repository";
import { adminAuditEvents, customers, entitlements, licenses } from "./schema";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type LicenseOwner = Pick<
  typeof licenses.$inferInsert,
  "customerId" | "entitlementId" | "activationLimit"
>;

@Injectable()
export class AdminRepository {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly access: DatabaseAccess,
    @Inject(LicenseKeyService) private readonly keys: LicenseKeyService,
    @Inject(LicenseKeyGenerator)
    private readonly generator: LicenseKeyGenerator,
    @Inject(RecoveryRepository) private readonly recovery: RecoveryRepository,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async withAudit(
    command: AuditCommand,
    mutation: (tx: Transaction) => Promise<string>,
  ) {
    const receipt = this.audit.prepare(command);
    const scope = JSON.stringify([
      receipt.actorId,
      receipt.action,
      receipt.targetType,
      receipt.targetId,
      receipt.idempotencyHash,
    ]);
    const outcome = await this.access.get().transaction(async (tx) => {
      // Wait for the original transaction before reading its immutable receipt.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${scope}, 0))`,
      );
      const [prior] = await tx
        .select({
          resultId: adminAuditEvents.resultId,
          payloadHash: adminAuditEvents.payloadHash,
        })
        .from(adminAuditEvents)
        .where(
          and(
            eq(adminAuditEvents.actorId, receipt.actorId),
            eq(adminAuditEvents.action, receipt.action),
            eq(adminAuditEvents.targetType, receipt.targetType),
            eq(adminAuditEvents.targetId, receipt.targetId),
            eq(adminAuditEvents.idempotencyHash, receipt.idempotencyHash),
          ),
        );
      if (prior) {
        if (prior.payloadHash !== receipt.payloadHash)
          throw new ConflictException("idempotency_conflict");
        return { resultId: prior.resultId };
      }
      await admitAdminCommand(tx, receipt);
      try {
        const resultId = await tx.transaction(async (commandTx) => {
          const id = await mutation(commandTx);
          await commandTx.insert(adminAuditEvents).values({
            ...receipt,
            resultId: id,
            metadata: this.audit.metadata(command, id),
          });
          return id;
        });
        return { resultId };
      } catch (error) {
        // Roll back both the effect and its receipt. Commit the admitted attempt even on failure.
        return { error };
      }
    });
    if ("error" in outcome) throw outcome.error;
    return outcome.resultId;
  }

  async issueLicense(
    input: AdminCommandContext & {
      customerId: string;
      activationLimit: number;
    },
  ) {
    const { customerId, activationLimit } = input;
    const licenseId = await this.withAudit(
      { ...input, action: "license.issue", targetId: customerId },
      async (tx) => {
        return this.issueManualLicense(tx, customerId, activationLimit);
      },
    );
    return { licenseId };
  }

  async issueManualLicense(
    tx: Transaction,
    customerId: string,
    activationLimit: number,
  ) {
    const [owner] = await tx
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.id, customerId))
      .for("key share");
    if (!owner) throw new NotFoundException();
    const [grant] = await tx
      .insert(entitlements)
      .values({
        customerId,
        code: "desktop_v1",
        sourceType: "manual",
        sourceId: randomUUID(),
        status: "active",
      })
      .returning({ id: entitlements.id });
    return this.createLicense(tx, {
      customerId,
      entitlementId: grant!.id,
      activationLimit,
    });
  }

  async replaceLicense(input: AdminCommandContext & { licenseId: string }) {
    const predecessorId = input.licenseId;
    const licenseId = await this.withAudit(
      { ...input, action: "license.replace", targetId: predecessorId },
      async (tx) => {
        // Reconciliation inspects all siblings before applying a refund. Serialize with that snapshot.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext('carvd-commerce'))`,
        );
        const [old] = await tx
          .select()
          .from(licenses)
          .where(eq(licenses.id, predecessorId))
          .for("update");
        if (!old || old.status !== "active")
          throw new ConflictException("license_not_replaceable");
        const [grant] = await tx
          .select()
          .from(entitlements)
          .where(
            and(
              eq(entitlements.id, old.entitlementId),
              eq(entitlements.customerId, old.customerId),
              eq(entitlements.code, "desktop_v1"),
            ),
          )
          .for("share");
        if (!grant || !isEntitlementActive(grant, new Date()))
          throw new ConflictException("license_not_replaceable");
        const successor = await this.createLicense(tx, {
          customerId: old.customerId,
          entitlementId: old.entitlementId,
          activationLimit: old.activationLimit,
        });
        await tx
          .update(licenses)
          .set({
            replacedByLicenseId: successor,
            status: "revoked",
            updatedAt: new Date(),
          })
          .where(eq(licenses.id, old.id));
        return successor;
      },
    );
    return { licenseId };
  }

  async issuePurchasedLicense(
    tx: Transaction,
    owner: LicenseOwner,
    purchaseId: string,
  ) {
    const command = {
      action: "license.issue" as const,
      actorId: "stripe",
      requestId: purchaseId,
      targetId: owner.customerId,
      idempotencyKey: purchaseId,
      activationLimit: owner.activationLimit,
    };
    const resultId = await this.createLicense(tx, owner, "stripe");
    await tx.insert(adminAuditEvents).values({
      ...this.audit.prepare(command),
      resultId,
      metadata: this.audit.metadata(command, resultId),
    });
    return resultId;
  }

  private async createLicense(
    tx: Transaction,
    owner: LicenseOwner,
    source: "manual" | "stripe" = "manual",
  ): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const key = this.generator.generate();
      const [created] = await tx
        .insert(licenses)
        .values({
          ...owner,
          keyFormatVersion: 1,
          keyHmac: this.keys.licenseKeyHmac(key),
          keyLastFour: key.slice(-4),
          keySuffixSafe: true,
          status: "active",
          source,
        })
        .onConflictDoNothing({ target: licenses.keyHmac })
        .returning({ id: licenses.id });
      if (!created) continue;
      await this.recovery.store(tx, "license", created.id, key);
      return created.id;
    }
    throw new Error("license_generation_unavailable");
  }
}
