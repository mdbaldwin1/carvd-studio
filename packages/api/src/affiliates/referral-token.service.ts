import { createHmac, randomBytes } from "node:crypto";

export const issueToken = () => randomBytes(32).toString("base64url");
export const referralHash = (secret: string, token: string) =>
  createHmac("sha256", secret)
    .update("affiliate-referral\0")
    .update(token)
    .digest("hex");

/** Domain-separated purchaser proof. The underlying normalized digest is never stored unsealed. */
export const settlementIdentityHmac = (secret: string, digest: string) =>
  createHmac("sha256", secret)
    .update("affiliate-settlement-identity\0")
    .update(digest)
    .digest("hex");
