import { describe, expect, it } from "vitest";
import { parseDatabaseArgument } from "./migrate";

describe("migration target selection", () => {
  it("requires an explicit target and never puts credentials in validation errors", () => {
    expect(() => parseDatabaseArgument([], {})).toThrow(
      "--database-env is required",
    );
    expect(() =>
      parseDatabaseArgument(
        ["--database", "credential-like-invalid-value"],
        {},
      ),
    ).toThrow("--database-env is required");
    expect(() =>
      parseDatabaseArgument(["--database-env", "DATABASE_URL"], {
        DATABASE_URL: "credential-like-invalid-value",
      }),
    ).not.toThrow("credential-like-invalid-value");
  });
  it("rejects non-disposable targets when the test database gate is active", () => {
    expect(() =>
      parseDatabaseArgument(["--database-env", "TEST_DATABASE_URL"], {
        TEST_DATABASE_URL: "postgresql://test@remote.invalid/production",
      }),
    ).toThrow("Disposable loopback test database required");
    expect(() =>
      parseDatabaseArgument(["--database-env", "DATABASE_URL"], {
        DATABASE_URL: "postgresql://test@127.0.0.1/production",
        TEST_DATABASE_URL: "set",
      }),
    ).toThrow("Disposable loopback test database required");
    expect(
      parseDatabaseArgument(["--database-env", "TEST_DATABASE_URL"], {
        TEST_DATABASE_URL: "postgresql://test@127.0.0.1/carvd_test",
      }),
    ).toBe("postgresql://test@127.0.0.1/carvd_test");
  });
  it("accepts only fixed environment names and requires their protected value", () => {
    expect(() =>
      parseDatabaseArgument(["--database-env", "OTHER"], {
        OTHER: "postgresql://test@127.0.0.1/carvd_test",
      }),
    ).toThrow();
    expect(() =>
      parseDatabaseArgument(["--database-env", "DATABASE_URL"], {}),
    ).toThrow("Database environment variable required");
  });
});
