import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AuditService } from "./audit.service";

describe("license audit allowlist", () => {
  const audit = new AuditService();
  const common = {
    actorId: "admin_example",
    requestId: randomUUID(),
    idempotencyKey: randomUUID(),
    targetId: randomUUID(),
  };
  it("projects only trusted typed fields and omits arbitrary input and plain idempotency tokens", () => {
    const command = {
      ...common,
      action: "license.issue" as const,
      activationLimit: 2,
      email: "private@example.invalid",
      metadata: { private: true },
    };
    const record = audit.prepare(command);
    expect(record).toMatchObject({
      action: "license.issue",
      targetType: "customer",
      targetId: common.targetId,
    });
    expect(JSON.stringify(record)).not.toContain(common.idempotencyKey);
    expect(JSON.stringify(record)).not.toContain(command.email);
    expect(record).not.toHaveProperty("metadata");
  });
  it("binds retries to the business payload while ignoring a new transport request ID", () => {
    const command = {
      ...common,
      action: "license.issue" as const,
      activationLimit: 2,
    };
    expect(
      audit.prepare({ ...command, requestId: randomUUID() }).payloadHash,
    ).toBe(audit.prepare(command).payloadHash);
    expect(
      audit.prepare({ ...command, activationLimit: 3 }).payloadHash,
    ).not.toBe(audit.prepare(command).payloadHash);
  });
  it.each([
    { action: "unknown" },
    { action: "license.issue", activationLimit: 0 },
    { targetId: "private@example.invalid" },
    { actorId: "private@example.invalid" },
    { requestId: "CARVD1-private-value" },
    { idempotencyKey: "" },
  ])("rejects invalid audit inputs with a constant error", (override) => {
    expect(() =>
      audit.prepare({
        ...common,
        action: "license.replace",
        ...override,
      } as Parameters<AuditService["prepare"]>[0]),
    ).toThrow(/^invalid_admin_command$/);
  });
});
