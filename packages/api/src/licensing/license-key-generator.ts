import { Injectable } from "@nestjs/common";
import { randomBytes } from "node:crypto";

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const format = /^CARVD1(?:-[0-9A-HJKMNP-TV-Z]{4}){7}$/i;

// CRC-10/ATM over the canonical ASCII payload. Two base32 characters encode all ten bits.
function checksum(payload: string): string {
  let crc = 0;
  for (const symbol of payload) {
    crc ^= symbol.charCodeAt(0) << 2;
    for (let bit = 0; bit < 8; bit++) {
      crc = ((crc << 1) ^ (crc & 0x200 ? 0x233 : 0)) & 0x3ff;
    }
  }
  return alphabet.charAt(crc >>> 5) + alphabet.charAt(crc & 31);
}

export function isGeneratedLicenseKey(key: string): boolean {
  if (!format.test(key) || key.length !== 41) return false;
  const symbols = key.slice(7).replaceAll("-", "").toUpperCase();
  return symbols.slice(-2) === checksum(symbols.slice(0, -2));
}

@Injectable()
export class LicenseKeyGenerator {
  generate(): string {
    let entropy: Buffer;
    try {
      entropy = randomBytes(26);
    } catch {
      throw new Error("license_generation_unavailable");
    }
    const payload = Array.from(entropy, (byte) => alphabet[byte & 31]).join("");
    const symbols = payload + checksum(payload);
    return "CARVD1-" + symbols.match(/.{4}/g)!.join("-");
  }
}
