import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const desktopOnly = {
  profile: "pr",
  desktop: "true",
  api: "false",
  website: "false",
  shared: "false",
  all: "false",
};
const desktopResults = {
  "api-tests": "skipped",
  "unit-tests": "success",
  "desktop-pr-e2e": "success",
  "desktop-release-e2e": "skipped",
  "desktop-release-macos-e2e": "skipped",
  "desktop-release-macos-gate": "skipped",
  "linux-package": "success",
  lint: "success",
  "website-tests": "skipped",
  "website-e2e": "skipped",
  "website-commerce-privacy": "skipped",
};

function runGate({
  outputs = desktopOnly,
  results = desktopResults,
  classifier = "success",
  env = {},
} = {}) {
  return spawnSync(
    process.execPath,
    [".github/scripts/assert-required-jobs.mjs"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_OUTPUT: "",
        GITHUB_STEP_SUMMARY: "",
        DESKTOP_SHARDS: "",
        ...env,
        CLASSIFIER_RESULT: classifier,
        CLASSIFIER_OUTPUTS: JSON.stringify(outputs),
        JOB_RESULTS: JSON.stringify(results),
      },
    },
  );
}

test("passes selected successful jobs and intentionally skipped unselected jobs", () => {
  const result = runGate();
  assert.equal(result.status, 0, result.stderr);
});

for (const status of ["failure", "cancelled", "skipped", undefined]) {
  test(`blocks a selected job with result ${status ?? "missing"}`, () => {
    const result = runGate({
      results: { ...desktopResults, "desktop-pr-e2e": status },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /desktop-pr-e2e/);
  });
}

for (const status of ["failure", "cancelled", "success", undefined]) {
  test(`blocks an unselected job with result ${status ?? "missing"} rather than intentional skip`, () => {
    const result = runGate({
      results: { ...desktopResults, "website-tests": status },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /website-tests/);
  });
}

test("blocks even apparently successful selected jobs when classification failed", () => {
  const result = runGate({ classifier: "failure" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /changes/);
});

test("blocks missing classifier flags rather than assuming false", () => {
  const result = runGate({ outputs: { ...desktopOnly, api: undefined } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /api/);
});

test("blocks inconsistent shared classification", () => {
  const result = runGate({ outputs: { ...desktopOnly, shared: "true" } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /changes/);
});

test("release requires all fast suites and full desktop E2E", () => {
  const outputs = {
    profile: "release",
    desktop: "true",
    api: "true",
    website: "true",
    shared: "true",
    all: "true",
  };
  const results = {
    "api-tests": "success",
    "unit-tests": "success",
    "desktop-pr-e2e": "skipped",
    "desktop-release-e2e": "success",
    "desktop-release-macos-e2e": "success",
    "desktop-release-macos-gate": "success",
    "linux-package": "success",
    lint: "success",
    "website-tests": "success",
    "website-e2e": "success",
    "website-commerce-privacy": "success",
  };
  assert.equal(runGate({ outputs, results }).status, 0);
  const dir = mkdtempSync(join(tmpdir(), "ci-release-selected-"));
  try {
    const output = join(dir, "outputs");
    assert.equal(
      runGate({
        outputs,
        results,
        env: { GITHUB_OUTPUT: output, DESKTOP_SHARDS: "1" },
      }).status,
      0,
    );
    const names = JSON.parse(readFileSync(output, "utf8").trim().split("=")[1]);
    assert.deepEqual(
      names.filter((name) => name.includes("macOS") || name.includes("macos")),
      [
        "macOS E2E shard 1 of 6",
        "macOS E2E shard 2 of 6",
        "macOS E2E shard 3 of 6",
        "macOS E2E shard 4 of 6",
        "macOS E2E shard 5 of 6",
        "macOS E2E shard 6 of 6",
        "E2E Tests (macos-latest)",
      ],
    );
  } finally {
    rmSync(dir, { recursive: true });
  }
  const failed = runGate({
    outputs,
    results: { ...results, "api-tests": "skipped" },
  });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /api-tests/);
});

test("exports the exact expected Linux shards to the budget checker even for direct PRs", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-selected-"));
  try {
    const output = join(dir, "outputs");
    const result = runGate({
      env: { GITHUB_OUTPUT: output, DESKTOP_SHARDS: "" },
    });
    assert.equal(result.status, 0, result.stderr);
    const names = JSON.parse(readFileSync(output, "utf8").trim().split("=")[1]);
    assert.deepEqual(names, [
      "Classify Changes",
      "Unit & Integration Tests",
      "Linux E2E shard 1 of 6",
      "Linux E2E shard 2 of 6",
      "Linux E2E shard 3 of 6",
      "Linux E2E shard 4 of 6",
      "Linux E2E shard 5 of 6",
      "Linux E2E shard 6 of 6",
      "Linux Package Smoke Test",
      "Lint & Type Check",
    ]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("matrix uses configured shard count; refuses zero, fractions, and oversized matrices", () => {
  for (const [count, expected] of [
    ["", [1, 2, 3, 4, 5, 6]],
    ["4", [1, 2, 3, 4]],
    ["2", [1, 2]],
    ["0", null],
    ["1.5", null],
    ["257", null],
  ]) {
    const result = spawnSync(
      process.execPath,
      [".github/scripts/assert-required-jobs.mjs", "--shard-indices"],
      {
        encoding: "utf8",
        env: { ...process.env, DESKTOP_SHARDS: count },
      },
    );
    if (expected) {
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), expected);
    } else {
      assert.equal(result.status, 1);
      assert.match(result.stderr, /shards/i);
    }
  }
});

test("a selected shard failure still exports the selection for the timing summary", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-failed-shard-"));
  try {
    const output = join(dir, "outputs");
    const result = runGate({
      env: { GITHUB_OUTPUT: output },
      results: { ...desktopResults, "desktop-pr-e2e": "failure" },
    });
    assert.equal(result.status, 1);
    assert.match(readFileSync(output, "utf8"), /Linux E2E shard 6 of 6/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
