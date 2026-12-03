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
  it.each([
    "host=remote.invalid",
    "host=%2Ftmp%2Fpostgres",
    "hostaddr=192.0.2.1",
    "port=6543",
    "database=production",
    "dbname=production",
    "db=production",
    "user=other",
    "connectionString=postgresql%3A%2F%2Fremote.invalid%2Fproduction",
    "host=127.0.0.1&host=remote.invalid",
    "%68ost=remote.invalid",
  ])(
    "rejects destination overrides (case %#) without exposing the URL",
    (query) => {
      const url = `postgresql://fixture@127.0.0.1/carvd_test?${query}`;
      expect(() =>
        parseDatabaseArgument(["--database-env", "TEST_DATABASE_URL"], {
          TEST_DATABASE_URL: url,
        }),
      ).toThrow("Disposable loopback test database required");
    },
  );
  it("preserves legitimate session and TLS options byte for byte", () => {
    const url =
      "postgresql://fixture@127.0.0.1:55494/carvd_test?options=-c%20timezone%3DUTC&sslmode=disable&application_name=migration&connect_timeout=10";
    expect(
      parseDatabaseArgument(["--database-env", "TEST_DATABASE_URL"], {
        TEST_DATABASE_URL: url,
      }),
    ).toBe(url);
  });
});
