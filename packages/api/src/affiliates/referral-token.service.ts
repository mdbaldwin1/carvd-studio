import { createHmac, randomBytes } from "node:crypto";

export const issueToken = () => randomBytes(32).toString("base64url");
export const referralHash = (secret: string, token: string) =>
  createHmac("sha256", secret)
    .update("affiliate-referral\0")
    .update(token)
    .digest("hex");
