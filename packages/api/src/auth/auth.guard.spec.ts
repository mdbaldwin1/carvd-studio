import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { ExecutionContextHost } from "@nestjs/core/helpers/execution-context-host";
import { Reflector } from "@nestjs/core";
import { describe, expect, it } from "vitest";
import { AuthGuard } from "./auth.guard";
import { RequireRole } from "./roles.decorator";
import type { Principal } from "./auth";

class Probe {
  @RequireRole("affiliate")
  affiliate() {}
  @RequireRole("admin")
  admin() {}
}

describe("protected API authorization", () => {
  const customer: Principal = {
    userId: "user",
    sessionId: "session",
    role: "customer",
    suspended: false,
    emailVerified: true,
    totpVerifiedAt: null,
  };
  async function authorize(route: keyof Probe, principal: Principal | null) {
    const request = { body: { role: "admin", emailVerified: true } };
    const guard = new AuthGuard(new Reflector(), {
      principal: async () => principal,
    });
    const context = new ExecutionContextHost(
      [request],
      Probe,
      Probe.prototype[route],
    );
    await guard.canActivate(context);
    return request;
  }
  it("requires a signed-in session", async () => {
    await expect(authorize("admin", null)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
  it.each(["customer", "affiliate"] as const)(
    "denies %s access to administration",
    async (role) => {
      await expect(
        authorize("admin", { ...customer, role }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    },
  );
  it.each([
    ["admin", "admin"],
    ["affiliate", "affiliate"],
  ] as const)(
    "binds an authorized %s principal to the request",
    async (role, route) => {
      const principal = { ...customer, role };
      expect(await authorize(route, principal)).toHaveProperty(
        "auth",
        principal,
      );
    },
  );
  it("denies a suspended affiliate and an unverified administrator", async () => {
    await expect(
      authorize("affiliate", {
        ...customer,
        role: "affiliate",
        suspended: true,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      authorize("admin", { ...customer, role: "admin", emailVerified: false }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
