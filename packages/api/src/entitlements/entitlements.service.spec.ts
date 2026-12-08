import { describe, expect, it } from "vitest";
import {
  EntitlementsService,
  isEntitlementActive,
} from "./entitlements.service";

describe("entitlement decisions", () => {
  const at = new Date("2026-11-16T12:00:00Z");
  it.each([
    ["active", null, null, true],
    ["suspended", null, null, false],
    ["revoked", null, null, false],
    ["active", "2026-11-16T12:00:01Z", null, false],
    ["active", "2026-11-16T12:00:00Z", null, true],
    ["active", null, "2026-11-16T12:00:00Z", false],
    ["active", null, "2026-11-16T12:00:01Z", true],
  ] as const)("decides %s from %s to %s", (status, start, end, expected) => {
    expect(
      isEntitlementActive(
        {
          status,
          startsAt: start ? new Date(start) : null,
          endsAt: end ? new Date(end) : null,
        },
        at,
      ),
    ).toBe(expected);
  });
  it("uses customer-scoped grants rather than another customer's grants", async () => {
    const service = new EntitlementsService({
      listEntitlements: async (customerId: string, code: string) =>
        customerId === "authorized" && code === "desktop_v1"
          ? [{ status: "active" as const, startsAt: null, endsAt: null }]
          : [],
    });
    expect(
      await service.hasActiveEntitlement("authorized", "desktop_v1", at),
    ).toBe(true);
    expect(await service.hasActiveEntitlement("other", "desktop_v1", at)).toBe(
      false,
    );
  });
});
