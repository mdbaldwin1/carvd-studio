import { sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { runImport } from "./import-legacy-licenses";
import { LegacyImportService } from "../src/commerce/legacy-import.service";
import { integrationContext } from "../test/integration/database-helper";
const input = () =>
  readFileSync(
    resolve(__dirname, "../test/fixtures/legacy-manifest.v1.json"),
    "utf8",
  );
const env = {
  LEGACY_TEST_MODE: "true",
  CARVD_DEPLOYMENT_ENV: "test",
};
const io = () => {
  const out: string[] = [],
    err: string[] = [];
  return {
    out,
    err,
    stdout: (s: string) => {
      out.push(s);
    },
    stderr: (s: string) => {
      err.push(s);
    },
  };
};
describe("streamed legacy importer", () => {
  it.each([
    { args: [] },
    { args: ["--apply", "--dry-run"] },
    { args: ["--token", "private-value"] },
  ])("requires exactly one import mode", async ({ args }) => {
    const output = io();
    expect(
      await runImport(args, Readable.from([input()]), env, output, async () => {
        throw new Error("must not initialize");
      }),
    ).toBe(1);
    expect(output.out).toEqual([]);
    expect(output.err.join("")).not.toContain("private-value");
  });
  it.each(["not-json", "{}", input() + input()])(
    "rejects malformed stdin before opening persistence",
    async (data) => {
      const output = io();
      let opened = false;
      expect(
        await runImport(
          ["--apply"],
          Readable.from([data]),
          env,
          output,
          async () => {
            opened = true;
            throw new Error("must not initialize");
          },
        ),
      ).toBe(1);
      expect(opened).toBe(false);
      expect(output.out).toEqual([]);
      expect(output.err.join("")).not.toMatch(/SYNTHETIC|example.invalid/);
    },
  );
  it("rejects oversized streams and mode mismatch before opening persistence", async () => {
    for (const [stream, target] of [
      [Readable.from([Buffer.alloc(64 * 1024 * 1024 + 1)]), env],
      [
        Readable.from([input()]),
        { LEGACY_TEST_MODE: "false", CARVD_DEPLOYMENT_ENV: "test" },
      ],
    ] as const) {
      const output = io();
      let opened = false;
      expect(
        await runImport(["--apply"], stream, target, output, async () => {
          opened = true;
          throw new Error("must not initialize");
        }),
      ).toBe(1);
      expect(opened).toBe(false);
    }
  });
  it.each([
    { CARVD_DEPLOYMENT_ENV: "production" },
    { VERCEL_ENV: "production" },
    { CARVD_DEPLOYMENT_ENV: "preview", VERCEL_ENV: "production" },
  ])(
    "rejects test-mode input for production boundary $CARVD_DEPLOYMENT_ENV/$VERCEL_ENV before opening persistence",
    async (deployment) => {
      const output = io();
      let opened = false;
      expect(
        await runImport(
          ["--apply"],
          Readable.from([input()]),
          { LEGACY_TEST_MODE: "true", ...deployment },
          output,
          async () => {
            opened = true;
            throw new Error("must not initialize");
          },
        ),
      ).toBe(1);
      expect(opened).toBe(false);
      expect(output.out).toEqual([]);
    },
  );
  it("redacts database failures and closes the service context", async () => {
    const output = io();
    let closed = false;
    expect(
      await runImport(
        ["--apply"],
        Readable.from([input()]),
        env,
        output,
        async () => ({
          service: {
            import: async () => {
              throw new Error("postgres://secret@db SYNTHETIC-Case-Key");
            },
          },
          close: async () => {
            closed = true;
          },
        }),
      ),
    ).toBe(1);
    expect(closed).toBe(true);
    expect(output.out).toEqual([]);
    expect(output.err.join("")).not.toMatch(/postgres|secret|SYNTHETIC/);
  });
  it("returns nonzero for repository conflicts and emits a redacted report", async () => {
    const output = io();
    let closed = false;
    const zero = {
      customers: 0,
      purchases: 0,
      entitlements: 0,
      licenses: 0,
      activations: 0,
    };
    expect(
      await runImport(
        ["--dry-run"],
        Readable.from([input()]),
        env,
        output,
        async () => ({
          service: {
            import: async () => ({
              mode: "dry-run",
              ok: false,
              sourceCounts: zero,
              inserted: zero,
              updated: zero,
              skipped: zero,
              recovery: {
                missingCustomerEmails: 0,
                missingLicenseKeys: 0,
                mismatchedCustomerEmails: 0,
                mismatchedLicenseKeys: 0,
              },
              conflicts: [{ code: "key_collision", recordId: "501" }],
            }),
          },
          close: async () => {
            closed = true;
          },
        }),
      ),
    ).toBe(1);
    expect(JSON.parse(output.out[0]!).conflicts).toEqual([
      { code: "key_collision", recordId: "501" },
    ]);
    expect(closed).toBe(true);
  });
  it("actual CLI failures expose no raw stdin, command args, or npm noise", () => {
    for (const script of [
      "export-lemonsqueezy.ts",
      "import-legacy-licenses.ts",
    ]) {
      const result = spawnSync(
        process.execPath,
        [
          resolve(__dirname, "../../../node_modules/tsx/dist/cli.mjs"),
          resolve(__dirname, script),
          "--token",
          "private-value",
        ],
        {
          input: input(),
          encoding: "utf8",
          env: {
            ...process.env,
            LEMON_SQUEEZY_API_KEY: "",
            LEGACY_TEST_MODE: "true",
          },
        },
      );
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).not.toMatch(
        /private-value|SYNTHETIC|example.invalid/,
      );
    }
  });
  it("initializes the real CLI context quietly and redacts missing database configuration", () => {
    const result = spawnSync(
      process.execPath,
      [
        resolve(__dirname, "../../../node_modules/tsx/dist/cli.mjs"),
        resolve(__dirname, "import-legacy-licenses.ts"),
        "--dry-run",
      ],
      {
        input: input(),
        encoding: "utf8",
        env: { ...process.env, DATABASE_URL: "", LEGACY_TEST_MODE: "true" },
      },
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      "Legacy import failed; check input, mode, and server configuration.\n",
    );
  });
});
describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "CLI dry-run and repeated apply",
  () => {
    it("returns a failing release gate for missing stored recovery data until backfilled", async () => {
      const context = await integrationContext();
      try {
        await context.reset();
        const service = new LegacyImportService(context.commerce);
        await service.import(JSON.parse(input()), "apply", true);
        await context.db.execute(sql`delete from license_secrets`);
        for (const [mode, status] of [
          ["--dry-run", 1],
          ["--apply", 0],
          ["--dry-run", 0],
        ] as const) {
          const output = io();
          expect(
            await runImport(
              [mode],
              Readable.from([input()]),
              env,
              output,
              async () => ({ service, close: async () => {} }),
            ),
          ).toBe(status);
          expect(JSON.parse(output.out[0]!).recovery.missingLicenseKeys).toBe(
            status,
          );
        }
      } finally {
        await context.close();
      }
    });
    it("streams a fake manifest in chunks and applies twice with zero second inserts", async () => {
      const context = await integrationContext();
      try {
        await context.reset();
        const service = new LegacyImportService(context.commerce);
        for (const [index, mode] of [
          "--dry-run",
          "--apply",
          "--apply",
        ].entries()) {
          const output = io(),
            text = input();
          expect(
            await runImport(
              [mode],
              Readable.from([
                Buffer.from(text.slice(0, 100)),
                Buffer.from(text.slice(100)),
              ]),
              env,
              output,
              async () => ({ service, close: async () => {} }),
            ),
          ).toBe(0);
          const report = JSON.parse(output.out[0]!);
          expect(report.ok).toBe(true);
          expect(output.err).toEqual([]);
          expect(output.out.join("")).not.toMatch(
            /SYNTHETIC|example.invalid|synthetic-provider-instance|checkedKeyHashes/,
          );
          if (index === 2) {
            expect(report.inserted).toEqual({
              customers: 0,
              purchases: 0,
              entitlements: 0,
              licenses: 0,
              activations: 0,
            });
            expect(report.skipped).toEqual({
              customers: 1,
              purchases: 1,
              entitlements: 1,
              licenses: 1,
              activations: 1,
            });
          }
        }
      } finally {
        await context.close();
      }
    });
  },
);
