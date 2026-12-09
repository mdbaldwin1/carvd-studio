import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { historySummary, launchSummary } from "./ci-observations.mjs";

const start = "2026-12-08T00:00:00Z";
const revision = "a".repeat(40);
function run(seconds, options = {}) {
  return {
    event: "pull_request",
    conclusion: "success",
    created_at: start,
    jobs: [
      { name: "Linux E2E shard 1 of 6", conclusion: "success" },
      {
        name: "PR Gate",
        conclusion: "success",
        completed_at: new Date(
          Date.parse(start) + seconds * 1000,
        ).toISOString(),
        steps: [{ name: `Read workflow run and job timings (${revision})` }],
      },
    ],
    ...options,
  };
}
test("P95 uses nearest rank on successful desktop PRs from the identical executed workflow", () => {
  const runs = Array.from({ length: 20 }, (_, i) => run(i + 1));
  const mixed = [
    run(999, { event: "workflow_dispatch" }),
    run(999, { conclusion: "failure" }),
    run(999, { jobs: run(999).jobs.slice(1) }),
    run(999, {
      jobs: [
        run(999).jobs[0],
        {
          ...run(999).jobs[1],
          steps: [{ name: "Read workflow run and job timings (old)" }],
        },
      ],
    }),
    ...runs,
  ];
  assert.deepEqual(historySummary(mixed, revision), {
    sampleSize: 20,
    p95Seconds: 19,
    status: "available",
  });
});
test("insufficient history explicitly reports its sample size without a percentile", () => {
  assert.deepEqual(historySummary([run(412)], revision), {
    sampleSize: 1,
    p95Seconds: null,
    status: "insufficient history",
  });
});
test("launch totals use only the current attempt's selected artifacts and distinguish partial coverage", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "ci-launches-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  function metrics(name, values, workers) {
    const path = join(directory, name);
    mkdirSync(path);
    writeFileSync(join(path, name + ".log"), values.join("\n") + "\n");
    workers.forEach((launches, i) =>
      writeFileSync(
        join(path, `worker-${i}.json`),
        JSON.stringify({ launches }),
      ),
    );
  }
  metrics(
    "desktop-metrics-shard-1-attempt-2",
    ["isolated", "reusable", "isolated"],
    [1],
  );
  metrics("desktop-metrics-shard-2-attempt-1", ["isolated"], []);
  const jobs = ["Linux E2E shard 1 of 2", "Linux E2E shard 2 of 2"];
  assert.deepEqual(launchSummary(directory, jobs, 2), {
    observedJobs: 1,
    expectedJobs: 2,
    total: 3,
    isolated: 2,
    reusable: 1,
    workerAttempts: 1,
    complete: false,
  });
  metrics("desktop-metrics-shard-2-attempt-2", ["reusable"], [1]);
  assert.deepEqual(launchSummary(directory, jobs, 2), {
    observedJobs: 2,
    expectedJobs: 2,
    total: 4,
    isolated: 2,
    reusable: 2,
    workerAttempts: 2,
    complete: true,
  });
  assert.equal(launchSummary(directory, jobs, 3).total, null);
});

test("a single downloaded artifact still identifies its shard when Actions extracts it directly into the target", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ci-one-launch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, "desktop-metrics-shard-2-attempt-1.log"),
    "isolated\n",
  );
  const observed = launchSummary(
    dir,
    ["Linux E2E shard 1 of 2", "Linux E2E shard 2 of 2"],
    1,
  );
  assert.equal(observed.total, 1);
  assert.equal(observed.observedJobs, 1);
  assert.equal(observed.complete, false);
  writeFileSync(join(dir, "worker-1.json"), "{");
  assert.equal(launchSummary(dir, ["Linux E2E shard 2 of 2"], 1).total, null);
});

test("release launch totals include all twelve macOS workers and exclude the aggregate gate", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "ci-release-launches-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  function metrics(key) {
    const name = `desktop-metrics-${key}-attempt-1`;
    const path = join(directory, name);
    mkdirSync(path);
    writeFileSync(join(path, name + ".log"), "isolated\n");
  }
  metrics("ubuntu-24.04");
  metrics("windows-latest");
  for (let shard = 1; shard <= 12; shard++) metrics(`macos-shard-${shard}`);

  const jobs = [
    "E2E Tests (ubuntu-latest)",
    "E2E Tests (windows-latest)",
    ...Array.from(
      { length: 12 },
      (_, index) => `macOS E2E shard ${index + 1} of 12`,
    ),
    "E2E Tests (macos-latest)",
  ];
  assert.deepEqual(launchSummary(directory, jobs, 1), {
    observedJobs: 14,
    expectedJobs: 14,
    total: 14,
    isolated: 14,
    reusable: 0,
    workerAttempts: 0,
    complete: true,
  });
});
