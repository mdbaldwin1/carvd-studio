import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { requiredJobs } from "./assert-required-jobs.mjs";
import { checkBudget, renderSummary } from "./check-ci-budget.mjs";

const at = (seconds) =>
  new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString();
const job = (name, start, end) => ({
  name,
  started_at: at(start),
  completed_at: at(end),
  conclusion: "success",
});
const selection = [
  "Classify Changes",
  "Linux E2E shard 1 of 2",
  "Linux E2E shard 2 of 2",
];
const fixture = {
  eventAt: at(0),
  gateAt: at(1500),
  profile: "pr",
  required: selection,
  jobs: [
    job(selection[2], 1000, 1100),
    job("Unselected job", 5, 1499),
    job(selection[0], 900, 905),
    job(selection[1], 1150, 1450),
  ],
};

test("excludes initial queue, includes later allocation and gate waits, and passes exactly 600 seconds", () => {
  const report = checkBudget(fixture);
  assert.equal(report.ok, true);
  assert.equal(report.firstRequiredStart, at(900));
  assert.equal(report.queueSeconds, 900);
  assert.equal(report.eventToGateSeconds, 1500);
  assert.equal(report.executionSeconds, 600);
  assert.deepEqual(
    report.jobs.map(({ name, seconds }) => [name, seconds]),
    [
      [selection[1], 300],
      [selection[2], 100],
      [selection[0], 5],
    ],
  );
  const summary = renderSummary(report);
  for (const term of ["600", "900", "1500", selection[1]])
    assert.ok(summary.includes(term));
});

test("exceeding the budget by one millisecond fails and retains measured evidence", () => {
  const report = checkBudget({ ...fixture, gateAt: at(1500.001) });
  assert.equal(report.ok, false);
  assert.equal(report.executionSeconds, 600.001);
  assert.match(renderSummary(report), /exceed/i);
});

test("release qualifies every named OS result without the PR execution limit", () => {
  const selected = requiredJobs("success", {
    profile: "release",
    desktop: "true",
    website: "true",
    api: "true",
    all: "true",
    shared: "true",
  });
  const required = ["Classify Changes", ...Object.values(selected).flat()];
  const jobs = required.map((name) => job(name, 900, 950));
  const release = {
    ...fixture,
    required,
    jobs,
    profile: "release",
    gateAt: at(5000),
  };
  assert.equal(checkBudget(release).ok, true);
  assert.throws(
    () =>
      checkBudget({
        ...release,
        jobs: jobs.filter((j) => j.name !== "E2E Tests (windows-latest)"),
      }),
    /windows-latest.*Re-run all jobs/,
  );
});

for (const [field, value] of [
  ["started_at", null],
  ["completed_at", ""],
  ["started_at", "bad"],
  ["completed_at", at(10)],
  ["completed_at", at(1600)],
]) {
  test(`rejects missing or inconsistent ${field} = ${value}`, () => {
    const jobs = fixture.jobs.map((item, i) =>
      i === 0 ? { ...item, [field]: value } : item,
    );
    assert.throws(() => checkBudget({ ...fixture, jobs }), /shard 2/);
  });
}

test("requires valid event and gate timestamps", () => {
  for (const input of [
    { eventAt: null },
    { gateAt: null },
    { eventAt: at(901) },
  ]) {
    assert.throws(() => checkBudget({ ...fixture, ...input }));
  }
});

test("cannot hide missing or ambiguous matrix members behind aggregate success", () => {
  for (const jobs of [
    fixture.jobs.slice(1),
    [...fixture.jobs, fixture.jobs[0]],
  ]) {
    assert.throws(() => checkBudget({ ...fixture, jobs }), /shard 2/);
  }
});

test("recognizes a reusable workflow caller prefix", () => {
  const jobs = fixture.jobs.map((item) => ({
    ...item,
    name: `Release qualification / ${item.name}`,
  }));
  assert.equal(checkBudget({ ...fixture, jobs }).ok, true);
});

test("failed, cancelled or skipped matrix members block the gate and report measured timings", () => {
  for (const conclusion of [
    "timed_out",
    "cancelled",
    "skipped",
    null,
    "failure",
  ]) {
    const jobs = fixture.jobs.map((item, i) =>
      i === 0 ? { ...item, conclusion } : item,
    );
    assert.equal(checkBudget({ ...fixture, jobs }).ok, false);
    assert.equal(
      checkBudget({ ...fixture, jobs, profile: "release" }).ok,
      false,
    );
    const report = checkBudget({ ...fixture, jobs, gateAt: at(1520) });
    assert.equal(report.ok, false);
    assert.equal(report.executionSeconds, 620);
    assert.match(renderSummary(report), /exceed/i);
    assert.ok(renderSummary(report).includes(conclusion ?? "missing"));
    assert.ok(renderSummary(report).includes(selection[2]));
  }
});

test("the final gate runs with missing required-job output and exits unsuccessfully", () => {
  // These tests also run in the classifier before npm ci.
  const workflow = readFileSync(
    new URL("../workflows/test.yml", import.meta.url),
    "utf8",
  );
  const gate = workflow.split(/^  pr-gate:$/m)[1].split(/^  [\w-]+:$/m)[0];
  const finalStep = gate.split(/^      - /m).at(-1);
  assert.match(finalStep, /^        if: always\(\) *$/m);
  assert.match(
    finalStep,
    /^        run: node \.github\/scripts\/check-ci-budget\.mjs "\$RUNNER_TEMP\/ci-jobs.json" *$/m,
  );

  const dir = mkdtempSync(join(tmpdir(), "ci-missing-selection-"));
  try {
    const jobs = join(dir, "ci-jobs.json");
    const now = Date.now();
    const eventAt = new Date(now - 3000).toISOString();
    writeFileSync(
      jobs,
      JSON.stringify([
        {
          name: "Classify Changes",
          conclusion: "success",
          started_at: new Date(now - 2000).toISOString(),
          completed_at: new Date(now - 1000).toISOString(),
        },
      ]),
    );
    for (const [required, status] of [
      ['["Classify Changes"]', 0],
      ["", 1],
    ]) {
      const result = spawnSync(
        process.execPath,
        [".github/scripts/check-ci-budget.mjs", jobs],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            PROFILE: "pr",
            EVENT_AT: eventAt,
            REQUIRED_JOB_NAMES: required,
            GITHUB_STEP_SUMMARY: "",
          },
        },
      );
      assert.equal(result.status, status, result.stdout + result.stderr);
      assert.equal(JSON.parse(result.stdout).ok, status === 0);
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("macOS release shards install pinned fixture binaries without Homebrew installs", () => {
  const workflow = readFileSync(
    new URL("../workflows/test.yml", import.meta.url),
    "utf8",
  );
  const macosJob = workflow
    .split(/^  desktop-release-macos-e2e:$/m)[1]
    .split(/^  [\w-]+:$/m)[0];
  const fixtureStep = macosJob
    .split(/^      - name: Install pinned licensing fixture tools$/m)[1]
    .split(/^      - name:/m)[0];

  assert.doesNotMatch(fixtureStep, /brew install/);
  assert.match(fixtureStep, /embedded_postgres-18\.6\.3/);
  assert.match(
    fixtureStep,
    /embedded-postgres-binaries-darwin-amd64-17\.12\.0/,
  );
  assert.match(
    fixtureStep,
    /49d00adef73bf29d310faae6f39fc95e47ab4d490246f867a7eeffaff9342e9e/,
  );
  assert.match(
    fixtureStep,
    /aa639f96ffc1358a6191364835d93a8739289cee01d95ff1eab54ffe365625a8/,
  );
  assert.match(fixtureStep, /pgcrypto\.control/);
  assert.match(fixtureStep, /shasum -a 256 -c/);
  assert.match(fixtureStep, /brew --prefix openssl@3/);
  assert.match(fixtureStep, /GITHUB_PATH/);
});

test("partial reruns fail closed and explain the full-attempt recovery", () => {
  assert.throws(
    () => checkBudget({ ...fixture, jobs: [fixture.jobs[0]] }),
    /Classify Changes.*Re-run all jobs/,
  );
});

test("reports observed test and setup step times and shard deviations from median", () => {
  const steps = [
    { ...job("Set up job", 1000, 1003) },
    { ...job("Install dependencies", 1003, 1010) },
    { ...job("Run Linux desktop shard", 1010, 1090) },
    { ...job("Upload raw shard report", 1090, 1100) },
  ];
  const report = checkBudget({
    ...fixture,
    jobs: fixture.jobs.map((j, i) => (i === 0 ? { ...j, steps } : j)),
  });
  const shard = report.jobs.find((j) => j.name === selection[2]);
  assert.equal(shard.setupSeconds, 10);
  assert.equal(shard.testSeconds, 80);
  assert.equal(
    report.jobs.find((j) => j.name === selection[0]).testSeconds,
    null,
  );
  assert.deepEqual(report.shardBalance, {
    medianSeconds: 200,
    maxDeviationPercent: 50,
    outsideTarget: [selection[1], selection[2]],
  });
  assert.match(renderSummary(report), /50%/);
});

test("missing optional step details preserve valid hard timing; a missing required completion still explains recovery", () => {
  const jobs = fixture.jobs.map((j) => ({ ...j, steps: null }));
  assert.equal(checkBudget({ ...fixture, jobs }).ok, true);
  assert.throws(
    () =>
      checkBudget({
        ...fixture,
        jobs: jobs.map((j) => ({ ...j, completed_at: null })),
      }),
    /timestamp.*Re-run all jobs/i,
  );
});
