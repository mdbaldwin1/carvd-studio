import { execSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

it("pins the deployed API to the supported Node 22 runtime", () => {
  const manifest = JSON.parse(
    readFileSync(resolve(__dirname, "../package.json"), "utf8"),
  ) as { engines?: { node?: string } };

  expect(manifest.engines?.node).toBe(">=22.12.0 <23");
});

it("ships only current application code after rebuilding over old compiled tests", () => {
  const api = resolve(__dirname, "..");
  const fixture = mkdtempSync(join(tmpdir(), "carvd-api-build-"));
  try {
    for (const file of ["package.json", "tsconfig.json", "tsconfig.build.json"])
      copyFileSync(join(api, file), join(fixture, file));
    symlinkSync(
      resolve(api, "../../node_modules"),
      join(fixture, "node_modules"),
      "junction",
    );
    mkdirSync(join(fixture, "src"));
    mkdirSync(join(fixture, "dist"));
    writeFileSync(join(fixture, "src/main.ts"), "export const ready = true;");
    writeFileSync(
      join(fixture, "src/current.integration-spec.ts"),
      "export const fixture = true;",
    );
    writeFileSync(
      join(fixture, "dist/obsolete.integration-spec.js"),
      "exports.fixture = true;",
    );
    execSync("npm run --silent build", {
      cwd: fixture,
      stdio: "pipe",
      timeout: 30000,
    });
    expect(existsSync(join(fixture, "dist/main.js"))).toBe(true);
    expect(existsSync(join(fixture, "dist/current.integration-spec.js"))).toBe(
      false,
    );
    expect(existsSync(join(fixture, "dist/obsolete.integration-spec.js"))).toBe(
      false,
    );
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}, 35000);
