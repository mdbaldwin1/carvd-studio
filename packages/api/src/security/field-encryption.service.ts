import { Inject, Injectable } from "@nestjs/common";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { Configuration } from "../config/configuration";

export interface FieldContext {
  entityType: string;
  entityId: string;
  field: string;
}
export type EncryptedField = {
  keyVersion: string;
  nonce: string;
  authTag: string;
  ciphertext: string;
};

function associatedData(context: FieldContext, keyVersion: string): Buffer {
  return Buffer.from(
    JSON.stringify([
      context.entityType,
      context.entityId,
      context.field,
      keyVersion,
    ]),
  );
}

export class FieldAuthenticationError extends Error {
  constructor() {
    super("field_authentication_failed");
  }
}
function decode(value: string): Buffer {
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) throw new FieldAuthenticationError();
  return bytes;
}

@Injectable()
export class FieldEncryptionService {
  constructor(
    @Inject(Configuration) private readonly configuration: Configuration,
  ) {}

  encrypt(context: FieldContext, plaintext: string): EncryptedField {
    const { activeVersion: keyVersion, keys } =
      this.configuration.fieldEncryption;
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", keys.get(keyVersion)!, nonce, {
      authTagLength: 16,
    });
    cipher.setAAD(associatedData(context, keyVersion));
    const ciphertext = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
    ]);
    return {
      keyVersion,
      nonce: nonce.toString("base64"),
      authTag: cipher.getAuthTag().toString("base64"),
      ciphertext: ciphertext.toString("base64"),
    };
  }
  decrypt(context: FieldContext, encrypted: EncryptedField): string {
    const key = this.configuration.fieldEncryption.keys.get(
      encrypted.keyVersion,
    );
    if (!key) throw new FieldAuthenticationError();
    try {
      const nonce = decode(encrypted.nonce);
      if (nonce.length !== 12) throw new FieldAuthenticationError();
      const decipher = createDecipheriv("aes-256-gcm", key, nonce, {
        authTagLength: 16,
      });
      decipher.setAAD(associatedData(context, encrypted.keyVersion));
      decipher.setAuthTag(decode(encrypted.authTag));
      return Buffer.concat([
        decipher.update(decode(encrypted.ciphertext)),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      throw new FieldAuthenticationError();
    }
  }
}
