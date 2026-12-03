import type { Request } from "express";
import { isIP } from "node:net";

export function trustedClientAddress(req: Request) {
  const vercelIP =
    process.env.VERCEL === "1"
      ? req.headers["x-vercel-forwarded-for"]
      : undefined;
  return typeof vercelIP === "string" && isIP(vercelIP)
    ? vercelIP
    : req.socket.remoteAddress;
}
