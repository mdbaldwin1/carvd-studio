import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { classifyChanges } from "./classify-changes.mjs";

const none = {
  desktop: false,
  api: false,
  website: false,
  shared: false,
  all: false,
};
const all = {
  desktop: true,
  api: true,
  website: true,
  shared: true,
  all: true,
};

const cases = [
  [
    "desktop-only",
    "packages/desktop/src/main/index.ts\n",
    { ...none, desktop: true },
  ],
  [
    "website-only",
    "packages/website/src/pages/Home.tsx\n",
    { ...none, website: true },
  ],
  [
    "API",
    "packages/api/src/licensing/licensing.service.ts\n",
    { ...none, api: true, desktop: true },
  ],
  [
    "desktop licensing",
    "packages/desktop/src/main/license-api.ts\n",
    { ...none, api: true, desktop: true },
  ],
  ["root lockfile", "package-lock.json\n", all],
  ["root settings", ".nvmrc\n", all],
  ["shared package", "packages/shared/src/contracts.ts\n", all],
  ["workflow", ".github/workflows/test.yml\n", all],
  [
    "documentation-only",
    "README.md\ndocs/runbooks/license-api-cutover.md\n",
    none,
  ],
  ["unknown path", "unrecognized/new-file.ts\n", all],
  ["case-mismatched docs directory", "DOCS/example.md\n", all],
  ["case-mismatched packages directory", "PACKAGES/DESKTOP/license.ts\n", all],
  [
    "desktop licensing with mixed-case filename",
    "packages/desktop/src/renderer/src/components/settings/LicenseSection.tsx\n",
    { ...none, api: true, desktop: true },
  ],
  [
    "mixed surface",
    "packages/desktop/src/main/index.ts\npackages/website/src/index.tsx\n",
    { ...none, desktop: true, website: true },
  ],
  ["empty diff", "", none],
  ["ambiguous path", "docs/../package.json\n", all],
  ["ambiguous blank line", "README.md\n\n", all],
];

for (const [name, paths, expected] of cases) {
  test(`classifies ${name}`, () => {
    assert.deepEqual(classifyChanges(paths), expected);
  });
}

test("selects all surfaces for a missing merge base", () => {
  assert.deepEqual(classifyChanges("", { missingBase: true }), all);
});

test("selects all surfaces for an ambiguous NUL-delimited Git path containing a newline", () => {
  assert.deepEqual(classifyChanges("docs/a\nb.md\0", { nul: true }), all);
});

test("writes JSON and GitHub outputs from the same classification", () => {
  const dir = mkdtempSync(join(tmpdir(), "classify-changes-"));
  try {
    const output = join(dir, "output");
    const result = spawnSync(
      process.execPath,
      [".github/scripts/classify-changes.mjs"],
      {
        input: "packages/website/src/pages/Home.tsx\n",
        encoding: "utf8",
        env: { ...process.env, GITHUB_OUTPUT: output },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { ...none, website: true });
    assert.equal(
      readFileSync(output, "utf8"),
      "desktop=false\napi=false\nwebsite=true\nshared=false\nall=false\n",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("selects all surfaces for a truncated NUL-delimited Git path list", () => {
  assert.deepEqual(classifyChanges("README.md", { nul: true }), all);
});
