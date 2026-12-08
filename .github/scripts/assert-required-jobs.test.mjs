import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
  "e2e-tests": "success",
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
} = {}) {
  return spawnSync(
    process.execPath,
    [".github/scripts/assert-required-jobs.mjs"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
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
      results: { ...desktopResults, "e2e-tests": status },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /e2e-tests/);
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
    "e2e-tests": "success",
    "linux-package": "success",
    lint: "success",
    "website-tests": "success",
    "website-e2e": "success",
    "website-commerce-privacy": "success",
  };
  assert.equal(runGate({ outputs, results }).status, 0);
  const failed = runGate({
    outputs,
    results: { ...results, "api-tests": "skipped" },
  });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /api-tests/);
});
