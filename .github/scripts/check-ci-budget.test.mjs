import assert from "node:assert/strict";
import { test } from "node:test";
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
  const report = checkBudget({
    ...fixture,
    profile: "release",
    gateAt: at(5000),
  });
  assert.equal(report.ok, true);
  assert.equal(report.executionSeconds, 4100);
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
