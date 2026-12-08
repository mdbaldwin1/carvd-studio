import { Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, isNull, or } from "drizzle-orm";
import { LicenseSecurityError } from "../licensing/contracts/license.contracts";
import {
  DRIZZLE_DATABASE,
  type Database,
  type DatabaseAccess,
  type DatabaseTransaction,
} from "./database.provider";
import {
  activations,
  certificateIssuances,
  entitlements,
  legacyActivationReleases,
  licenses,
} from "./schema";
import {
  isEntitlementActive,
  type ActivationMutation,
  type ActivationMutationResult,
  type DeactivationMutation,
  type EntitlementReader,
  type EntitlementRecord,
  type LicenseRecord,
} from "./contracts";

type LicenseReader = Pick<Database, "select">;

// Imported keys always retain byte-exact priority. Only native keys accept a case-folded alias.
function lookup(db: LicenseReader, exact: string, generated?: string) {
  const exactMatch = eq(licenses.keyHmac, exact);
  const query = db
    .select()
    .from(licenses)
    .where(
      generated
        ? or(
            exactMatch,
            and(
              eq(licenses.keyFormatVersion, 1),
              eq(licenses.keyHmac, generated),
            ),
          )
        : exactMatch,
    );
  return query.orderBy(desc(exactMatch)).limit(1);
}

@Injectable()
export class LicenseRepository implements EntitlementReader {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly access: DatabaseAccess,
  ) {}
  async findLicenseForValidation(
    keyHmac: string,
    generatedKeyHmac?: string,
  ): Promise<LicenseRecord | null> {
    return (
      (await lookup(this.access.get(), keyHmac, generatedKeyHmac))[0] ?? null
    );
  }
  async listEntitlements(
    customerId: string,
    code: "desktop_v1",
  ): Promise<(EntitlementRecord & { id: string })[]> {
    return this.access
      .get()
      .select()
      .from(entitlements)
      .where(
        and(
          eq(entitlements.customerId, customerId),
          eq(entitlements.code, code),
        ),
      );
  }
  async findActiveInstallation(licenseId: string, deviceIdHash: string) {
    return (
      (
        await this.access
          .get()
          .select()
          .from(activations)
          .where(
            and(
              eq(activations.licenseId, licenseId),
              eq(activations.deviceIdHash, deviceIdHash),
              isNull(activations.deactivatedAt),
            ),
          )
      )[0] ?? null
    );
  }
  async activateInstallation(input: ActivationMutation) {
    return this.access.get().transaction((tx) => this.activate(tx, input));
  }
  async activateAndIssueCertificate(
    input: ActivationMutation,
    sign: (result: ActivationMutationResult) => string,
  ) {
    return this.access.get().transaction(async (tx) => {
      const result = await this.activate(tx, input);
      const certificate = sign(result);
      await tx.insert(certificateIssuances).values({
        activationId: result.activationId,
        issuedAt: input.at,
      });
      return {
        licenseId: result.licenseId,
        activationId: result.activationId,
        certificate,
      };
    });
  }
  private async activate(
    tx: DatabaseTransaction,
    input: ActivationMutation,
  ): Promise<ActivationMutationResult> {
    // Every slot mutation locks the same license row before observing activations.
    const license = (
      await lookup(tx, input.keyHmac, input.generatedKeyHmac).for("update")
    )[0];
    if (!license) throw new LicenseSecurityError("invalid_license");
    if (license.status !== "active")
      throw new LicenseSecurityError(
        license.status === "disabled" ? "license_disabled" : "license_revoked",
      );
    const grant = (
      await tx
        .select()
        .from(entitlements)
        .where(
          and(
            eq(entitlements.id, license.entitlementId),
            eq(entitlements.customerId, license.customerId),
            eq(entitlements.code, "desktop_v1"),
          ),
        )
        .for("share")
    )[0];
    if (!grant || !isEntitlementActive(grant, input.at))
      throw new LicenseSecurityError("entitlement_inactive");
    const all = await tx
      .select()
      .from(activations)
      .where(eq(activations.licenseId, license.id));
    const active = all.filter((row) => row.deactivatedAt === null);
    const existing = active.find(
      (row) => row.deviceIdHash === input.deviceIdHash,
    );
    const result = (
      activationId: string,
      migrationReplacement = false,
    ): ActivationMutationResult => ({
      licenseId: license.id,
      activationId,
      customerId: license.customerId,
      entitlements: ["desktop_v1"],
      migrationReplacement,
    });
    if (existing)
      return result(
        existing.id,
        license.migrationReplacementUsedAt !== null &&
          existing.carvdActivatedAt?.getTime() ===
            license.migrationReplacementUsedAt.getTime(),
      );
    const legacy =
      input.legacyInstanceId &&
      active.find(
        (row) =>
          row.legacyInstanceId === input.legacyInstanceId &&
          row.carvdActivatedAt === null,
      );
    if (legacy) {
      await tx
        .update(activations)
        .set({
          deviceIdHash: input.deviceIdHash,
          deviceName: input.deviceName,
          carvdActivatedAt: input.at,
        })
        .where(eq(activations.id, legacy.id));
      return result(legacy.id);
    }
    let replacement = false;
    if (active.length >= license.activationLimit) {
      replacement =
        Boolean(input.legacyInstanceId) &&
        license.source === "lemonsqueezy" &&
        license.migrationReplacementUsedAt === null &&
        !all.some((row) => row.carvdActivatedAt !== null) &&
        active.some((row) => row.legacyInstanceId !== null);
      if (!replacement)
        throw new LicenseSecurityError("activation_limit_reached");
      await tx
        .update(licenses)
        .set({ migrationReplacementUsedAt: input.at, updatedAt: input.at })
        .where(eq(licenses.id, license.id));
    }
    const inserted = (
      await tx
        .insert(activations)
        .values({
          licenseId: license.id,
          deviceIdHash: input.deviceIdHash,
          deviceName: input.deviceName,
          activatedAt: input.at,
          carvdActivatedAt: input.at,
          legacyInstanceId:
            input.legacyInstanceId &&
            !all.some((row) => row.legacyInstanceId === input.legacyInstanceId)
              ? input.legacyInstanceId
              : null,
        })
        .returning()
    )[0]!;
    return result(inserted.id, replacement);
  }
  async deactivateInstallation(input: DeactivationMutation): Promise<boolean> {
    return this.access.get().transaction(async (tx) => {
      const license = (
        await lookup(tx, input.keyHmac, input.generatedKeyHmac).for("update")
      )[0];
      if (!license) return false;
      const matching = await tx
        .select()
        .from(activations)
        .where(
          and(
            eq(activations.licenseId, license.id),
            input.legacyInstanceId
              ? or(
                  eq(activations.deviceIdHash, input.deviceIdHash),
                  eq(activations.legacyInstanceId, input.legacyInstanceId),
                )
              : eq(activations.deviceIdHash, input.deviceIdHash),
          ),
        );
      const deviceMatches = matching.filter(
        (row) => row.deviceIdHash === input.deviceIdHash,
      );
      // Once this device has ever been the target, retries must remain bound to
      // it rather than falling through to a different active legacy row.
      if (
        deviceMatches.length &&
        !deviceMatches.some((row) => row.deactivatedAt === null)
      )
        return true;
      if (!deviceMatches.length && input.legacyInstanceId)
        await tx
          .insert(legacyActivationReleases)
          .values({
            licenseId: license.id,
            legacyInstanceId: input.legacyInstanceId,
            releasedAt: input.at,
          })
          .onConflictDoNothing({
            target: [
              legacyActivationReleases.licenseId,
              legacyActivationReleases.legacyInstanceId,
            ],
          });
      if (!matching.length) return Boolean(input.legacyInstanceId);
      const legacyMatches = matching.filter(
        (row) =>
          input.legacyInstanceId !== undefined &&
          row.legacyInstanceId === input.legacyInstanceId,
      );
      const target =
        deviceMatches.find((row) => row.deactivatedAt === null) ??
        legacyMatches.find((row) => row.deactivatedAt === null);
      if (!target && legacyMatches.length) {
        const historical = legacyMatches[0]!;
        if (historical.carvdDeactivatedAt === null)
          await tx
            .update(activations)
            .set({ carvdDeactivatedAt: input.at })
            .where(eq(activations.id, historical.id));
        return true;
      }
      if (!target) return true;
      await tx
        .update(activations)
        .set({ deactivatedAt: input.at, carvdDeactivatedAt: input.at })
        .where(
          and(eq(activations.id, target.id), isNull(activations.deactivatedAt)),
        );
      return true;
    });
  }
}
