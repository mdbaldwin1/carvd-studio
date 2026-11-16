import { describe, expect, it } from "vitest";
import { parseDatabaseArgument } from "./migrate";

describe("migration target selection", () => {
  it("requires an explicit target and never puts credentials in validation errors", () => {
    expect(() => parseDatabaseArgument([])).toThrow("--database is required");
    expect(() =>
      parseDatabaseArgument(["--database", "credential-like-invalid-value"]),
    ).toThrow("Invalid database URL");
    expect(() =>
      parseDatabaseArgument(["--database", "credential-like-invalid-value"]),
    ).not.toThrow("credential-like-invalid-value");
  });
  it("rejects non-disposable targets when the test database gate is active", () => {
    expect(() =>
      parseDatabaseArgument(
        ["--database", "postgresql://test@remote.invalid/production"],
        true,
      ),
    ).toThrow("Disposable loopback test database required");
    expect(() =>
      parseDatabaseArgument(
        ["--database", "postgresql://test@127.0.0.1/production"],
        true,
      ),
    ).toThrow("Disposable loopback test database required");
    expect(
      parseDatabaseArgument(
        ["--database", "postgresql://test@127.0.0.1/carvd_test"],
        true,
      ),
    ).toBe("postgresql://test@127.0.0.1/carvd_test");
  });
});
