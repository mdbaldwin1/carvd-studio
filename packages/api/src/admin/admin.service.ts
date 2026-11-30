import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import {
  AFFILIATE_PROGRAM,
  type AffiliateProgramPort,
} from "../affiliates/affiliates.service";
import { Configuration } from "../config/configuration";
import { AdminRepository } from "../database/admin.repository";
import type { DatabaseTransaction } from "../database/database.provider";
import {
  customerEmailHmac,
  RecoveryRepository,
} from "../database/recovery.repository";
import { activations, licenses } from "../database/schema";
import type { AdminCommandContext } from "./audit.service";

export const DELIVERY_OUTBOX = "CARVD_DELIVERY_OUTBOX";
export interface DeliveryOutboxPort {
  enqueueResend(tx: DatabaseTransaction, licenseId: string): Promise<string>;
}
export const pendingDeliveryOutbox: DeliveryOutboxPort = {
  async enqueueResend() {
    throw new ServiceUnavailableException();
  },
};

@Injectable()
export class AdminService {
  constructor(
    @Inject(AdminRepository) private readonly admin: AdminRepository,
    @Inject(RecoveryRepository) private readonly recovery: RecoveryRepository,
    @Inject(Configuration) private readonly config: Configuration,
    @Inject(AFFILIATE_PROGRAM)
    private readonly affiliates: AffiliateProgramPort,
    @Inject(DELIVERY_OUTBOX) private readonly delivery: DeliveryOutboxPort,
  ) {}
  async issue(
    ctx: AdminCommandContext,
    customerId: string,
    activationLimit: number,
  ) {
    const { licenseId } = await this.admin.issueLicense({
      ...ctx,
      customerId,
      activationLimit,
    });
    return { licenseId };
  }
  async replace(ctx: AdminCommandContext, id: string) {
    const { licenseId } = await this.admin.replaceLicense({
      ...ctx,
      licenseId: id,
    });
    return { licenseId, offlineCertificatesRemainValid: true };
  }
  async reveal(
    ctx: AdminCommandContext,
    targetId: string,
    kind: "license" | "customer",
  ) {
    let decrypt: (() => string) | undefined;
    await this.admin.withAudit(
      {
        ...ctx,
        targetId,
        action: kind === "license" ? "license.reveal" : "customer.reveal-email",
      },
      async (tx) => {
        decrypt = await this.recovery.prepareReveal(tx, kind, targetId);
        if (!decrypt) throw new NotFoundException();
        return targetId;
      },
    );
    // withAudit returns only after commit. A replay skips its callback and cannot reveal twice.
    if (!decrypt) throw new ConflictException();
    const plaintext = decrypt();
    return kind === "license" ? { key: plaintext } : { email: plaintext };
  }
  async limit(
    ctx: AdminCommandContext,
    targetId: string,
    activationLimit: number,
  ) {
    const licenseId = await this.admin.withAudit(
      { ...ctx, targetId, action: "license.limit", activationLimit },
      async (tx) => {
        const [changed] = await tx
          .update(licenses)
          .set({
            activationLimit,
            adminActivationLimit: activationLimit,
            updatedAt: new Date(),
          })
          .where(eq(licenses.id, targetId))
          .returning({ id: licenses.id });
        if (!changed) throw new NotFoundException();
        return changed.id;
      },
    );
    return { licenseId, activationLimit };
  }
  async revoke(ctx: AdminCommandContext, targetId: string) {
    const licenseId = await this.admin.withAudit(
      { ...ctx, targetId, action: "license.revoke" },
      async (tx) => {
        const at = new Date();
        const [changed] = await tx
          .update(licenses)
          .set({ adminRevokedAt: at, status: "revoked", updatedAt: at })
          .where(eq(licenses.id, targetId))
          .returning({ id: licenses.id });
        if (!changed) throw new NotFoundException();
        return changed.id;
      },
    );
    return {
      licenseId,
      status: "revoked" as const,
      offlineCertificatesRemainValid: true,
    };
  }
  async deactivate(ctx: AdminCommandContext, targetId: string) {
    const deviceId = await this.admin.withAudit(
      { ...ctx, targetId, action: "device.deactivate" },
      async (tx) => {
        // Match the licensing/import lock order so the release survives a concurrent provider snapshot.
        const [owner] = await tx
          .select({ id: licenses.id })
          .from(licenses)
          .innerJoin(activations, eq(licenses.id, activations.licenseId))
          .where(eq(activations.id, targetId))
          .for("update", { of: licenses });
        if (!owner) throw new NotFoundException();
        const at = new Date();
        const [changed] = await tx
          .update(activations)
          .set({ carvdDeactivatedAt: at, deactivatedAt: at })
          .where(
            and(
              eq(activations.id, targetId),
              isNull(activations.deactivatedAt),
            ),
          )
          .returning({ id: activations.id });
        if (!changed) throw new ConflictException();
        return changed.id;
      },
    );
    return { deviceId, deactivated: true };
  }
  async resend(ctx: AdminCommandContext, targetId: string) {
    const deliveryId = await this.admin.withAudit(
      { ...ctx, targetId, action: "license.resend" },
      (tx) => this.delivery.enqueueResend(tx, targetId),
    );
    return { deliveryId };
  }
  async invite(ctx: AdminCommandContext, email: string) {
    // Creation has no existing target. Bind its opaque UUID to actor and retry key; changed emails conflict.
    const bytes = createHash("sha256")
      .update(
        JSON.stringify([
          "affiliate.invitation",
          ctx.actorId,
          ctx.idempotencyKey,
        ]),
      )
      .digest()
      .subarray(0, 16);
    bytes[6] = (bytes[6]! & 15) | 0x80;
    bytes[8] = (bytes[8]! & 63) | 0x80;
    const hex = bytes.toString("hex");
    const targetId = [
      hex.slice(0, 8),
      hex.slice(8, 12),
      hex.slice(12, 16),
      hex.slice(16, 20),
      hex.slice(20),
    ].join("-");
    const emailHmac = customerEmailHmac(
      email,
      this.config.licenseKeyHmacPepper,
    );
    const invitationId = await this.admin.withAudit(
      { ...ctx, action: "affiliate.invite", targetId, emailHmac },
      async (tx) => {
        await this.affiliates.invite(tx, { invitationId: targetId, email });
        return targetId;
      },
    );
    return { invitationId };
  }
}
