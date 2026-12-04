import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const configPath = resolve(process.cwd(), "vercel.json");

describe("Vercel schedules", () => {
  it("uses named schedules instead of deprecated cron jobs", () => {
    const config = JSON.parse(readFileSync(configPath, "utf8")) as {
      crons?: unknown;
      schedules?: Record<
        string,
        { path?: string; requestMethod?: string; schedule?: string }
      >;
    };

    expect(config.crons).toBeUndefined();
    expect(config.schedules).toEqual({
      "affiliate-reconciliation": {
        path: "/v1/cron/affiliate-reconciliation",
        requestMethod: "GET",
        schedule: "*/5 * * * *",
      },
      "license-delivery": {
        path: "/v1/cron/license-delivery",
        requestMethod: "GET",
        schedule: "*/5 * * * *",
      },
    });
  });
});
