import { ForbiddenException } from "@nestjs/common";
import { ExecutionContextHost } from "@nestjs/core/helpers/execution-context-host";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecentAdminAuthGuard } from "./recent-auth.guard";
import type { Principal } from "./auth";

describe("sensitive administrator actions", () => {
  const now = Date.UTC(2026, 10, 30, 12);
  afterEach(() => vi.useRealTimers());
  function check(age: number | null, role: Principal["role"] = "admin") {
    vi.useFakeTimers().setSystemTime(now);
    const auth: Principal = {
      sessionId: "session",
      userId: "user",
      role,
      emailVerified: true,
      suspended: false,
      totpVerifiedAt: age === null ? null : new Date(now - age),
    };
    return new RecentAdminAuthGuard().canActivate(
      new ExecutionContextHost([
        {
          auth,
          body: { totpVerifiedAt: new Date(now) },
          headers: { "x-totp-verified-at": new Date(now).toISOString() },
        },
      ]),
    );
  }
  it.each([0, 599999, 600000])("accepts a session verified %i ms ago", (age) =>
    expect(check(age)).toBe(true),
  );
  it.each([null, -1, 600001])(
    "requires a current server-side TOTP event (age %s)",
    (age) => expect(() => check(age)).toThrow(ForbiddenException),
  );
  it("requires an administrator even after successful TOTP", () =>
    expect(() => check(0, "affiliate")).toThrow(ForbiddenException));
});
