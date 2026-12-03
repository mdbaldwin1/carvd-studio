import { Inject, Injectable } from "@nestjs/common";
import { createHmac } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { Configuration } from "../config/configuration";
import { LicenseSecurityError } from "../licensing/contracts/license.contracts";
import {
  FieldAuthenticationError,
  FieldEncryptionService,
  type EncryptedField,
} from "../security/field-encryption.service";
import { licenseKeyHmac } from "../security/license-key.service";
import type { Database } from "./database.provider";
import { customers, customerSecrets, licenses, licenseSecrets } from "./schema";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Kind = "customer" | "license";
type RecoveryRow = { id: string; hash: string } & (
  | EncryptedField
  | { keyVersion: null }
);
interface Candidate {
  id: string;
  plaintext: string;
  // Stale provider snapshots may fill a matching gap, but cannot change a value.
  authoritative: boolean;
}
export function customerEmailHmac(email: string, pepper: string): string {
  return createHmac("sha256", pepper)
    .update(`customer-email\0${email.trim().toLowerCase()}`)
    .digest("hex");
}
function contextFor(kind: Kind, id: string) {
  return {
    entityType: kind,
    entityId: id,
    field: kind === "customer" ? "email" : "key",
  };
}
const bindings = {
  customer: {
    parent: customers,
    hash: customers.emailHash,
    secret: customerSecrets,
    foreignKey: customerSecrets.customerId,
  },
  license: {
    parent: licenses,
    hash: licenses.keyHmac,
    secret: licenseSecrets,
    foreignKey: licenseSecrets.licenseId,
  },
};
@Injectable()
export class RecoveryRepository {
  constructor(
    @Inject(FieldEncryptionService)
    private readonly encryption: FieldEncryptionService,
    @Inject(Configuration) private readonly configuration: Configuration,
  ) {}

  async inspect(
    tx: Transaction,
    kind: Kind,
    candidates: Candidate[],
    scope: "import" | "event",
  ) {
    const incoming = new Map(
      candidates.map((candidate) => [candidate.id, candidate]),
    );
    const writes = new Map(incoming);
    const { parent, hash, secret, foreignKey } = bindings[kind];
    let missing = 0,
      mismatched = 0,
      backfills = 0;
    const fingerprint = kind === "license" ? licenseKeyHmac : customerEmailHmac;
    const scopeFilter =
      scope === "import"
        ? sql`true`
        : sql`
      ${parent.id} in (select value::uuid from jsonb_array_elements_text(${JSON.stringify([...incoming.keys()])}::jsonb))`;
    // Operator reports cover every persisted owner, including omitted manifest rows.
    // Webhooks verify only their scope. Keyset pages bound memory during a full integrity check.
    let cursor: string | undefined;
    const pageSize = 256;
    for (;;) {
      const page = await tx.execute<RecoveryRow>(sql`
        select ${parent.id} as id, ${hash} as hash, ${secret.keyVersion} as "keyVersion",
          ${secret.nonce} as nonce, ${secret.authTag} as "authTag", ${secret.ciphertext} as ciphertext
        from ${parent} left join ${secret} on ${foreignKey} = ${parent.id}
        where ${scopeFilter} and ${cursor ? sql`${parent.id} > ${cursor}::uuid` : sql`true`}
        order by ${parent.id} limit ${pageSize}
      `);
      for (const row of page.rows) {
        writes.delete(row.id);
        const candidate = incoming.get(row.id);
        if (row.keyVersion === null) {
          missing++;
          if (
            candidate &&
            fingerprint(
              candidate.plaintext,
              this.configuration.licenseKeyHmacPepper,
            ) === row.hash
          ) {
            writes.set(row.id, candidate);
            backfills++;
          } else if (candidate?.authoritative) {
            // Never silently backfill a different value against a historical HMAC.
            mismatched++;
          }
          continue;
        }
        try {
          const recovered = this.encryption.decrypt(
            contextFor(kind, row.id),
            row,
          );
          if (
            fingerprint(recovered, this.configuration.licenseKeyHmacPepper) !==
            row.hash
          ) {
            mismatched++;
          } else if (
            candidate?.authoritative &&
            candidate.plaintext !== recovered
          ) {
            writes.set(row.id, candidate);
          }
        } catch (error) {
          if (
            !(
              error instanceof FieldAuthenticationError ||
              error instanceof LicenseSecurityError
            )
          )
            throw error;
          mismatched++;
        }
      }
      if (page.rows.length < pageSize) break;
      cursor = page.rows[page.rows.length - 1]!.id;
    }
    return { missing, mismatched, backfills, writes };
  }

  /** Read an authenticated envelope in the audit transaction; decrypt only after its receipt commits. */
  async prepareReveal(tx: Transaction, kind: Kind, id: string) {
    const { parent, hash, secret, foreignKey } = bindings[kind];
    const [row] = await tx
      .select({
        id: parent.id,
        hash,
        keyVersion: secret.keyVersion,
        nonce: secret.nonce,
        authTag: secret.authTag,
        ciphertext: secret.ciphertext,
      })
      .from(parent)
      .innerJoin(secret, eq(foreignKey, parent.id))
      .where(eq(parent.id, id));
    if (!row) return undefined;
    return () => {
      const value = this.encryption.decrypt(contextFor(kind, row.id), row);
      const fingerprint =
        kind === "license" ? licenseKeyHmac : customerEmailHmac;
      if (
        fingerprint(value, this.configuration.licenseKeyHmacPepper) !== row.hash
      )
        throw new FieldAuthenticationError();
      return value;
    };
  }

  async store(
    tx: Transaction,
    kind: Kind,
    id: string,
    plaintext: string,
  ): Promise<void> {
    const encrypted = this.encryption.encrypt(contextFor(kind, id), plaintext);
    if (kind === "customer") {
      await tx
        .insert(customerSecrets)
        .values({ customerId: id, ...encrypted })
        .onConflictDoUpdate({
          target: customerSecrets.customerId,
          set: encrypted,
        });
    } else {
      await tx
        .insert(licenseSecrets)
        .values({ licenseId: id, ...encrypted })
        .onConflictDoUpdate({
          target: licenseSecrets.licenseId,
          set: encrypted,
        });
    }
  }
}
