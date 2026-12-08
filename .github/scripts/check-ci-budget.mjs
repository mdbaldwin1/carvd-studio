import { appendFileSync, readFileSync } from "node:fs";
import { launchSummary } from "./ci-observations.mjs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const budgetSeconds = 600;
const classifier = "Classify Changes";
const retryAdvice =
  "Use Re-run all jobs to collect every required job in one attempt.";

function timestamp(value, label) {
  const time = Date.parse(value);
  if (typeof value !== "string" || !Number.isFinite(time)) {
    throw new Error(
      `Missing or invalid timestamp for ${label}. ${retryAdvice}`,
    );
  }
  return time;
}

// These are durations of named workflow steps. The desktop test step includes
// the licensing fixture and Electron build inside its wrapper.
function stepDurations(steps) {
  if (!Array.isArray(steps)) return { setupSeconds: null, testSeconds: null };
  const setup =
    /^(Set up job$|Checkout code|Setup Node|Install |Prepare Electron|Apply committed migrations|Locate local licensing|Run actions\/(checkout|setup-node)@|Run npm ci$)/;
  const test =
    /^(Run .*?(?:tests?|suite|shard)\b|Verify the built website|Verify CI scripts|Check isolated licensing test trust)/i;
  function sum(pattern) {
    const matching = steps.filter(
      (s) => pattern.test(s.name) && s.conclusion !== "skipped",
    );
    if (!matching.length) return null;
    const durations = matching.map(
      (s) => (Date.parse(s.completed_at) - Date.parse(s.started_at)) / 1000,
    );
    return durations.every((n) => Number.isFinite(n) && n >= 0)
      ? durations.reduce((a, b) => a + b, 0)
      : null;
  }
  return { setupSeconds: sum(setup), testSeconds: sum(test) };
}

function shardBalance(jobs) {
  const shards = jobs.filter((j) =>
    /^Linux E2E shard \d+ of \d+$/.test(j.name),
  );
  if (!shards.length) return null;
  const seconds = shards.map((j) => j.seconds).sort((a, b) => a - b);
  const mid = Math.floor(seconds.length / 2);
  const medianSeconds =
    seconds.length % 2 ? seconds[mid] : (seconds[mid - 1] + seconds[mid]) / 2;
  if (!medianSeconds) return null;
  const deviation = (j) => Math.abs(j.seconds / medianSeconds - 1) * 100;
  return {
    medianSeconds,
    maxDeviationPercent:
      Math.round(Math.max(...shards.map(deviation)) * 10) / 10,
    outsideTarget: shards
      .filter((j) => Math.abs(j.seconds - medianSeconds) > 0.2 * medianSeconds)
      .map((j) => j.name),
  };
}

export function checkBudget({
  eventAt,
  gateAt,
  profile,
  required,
  jobs,
  history = { status: "unavailable", sampleSize: null, p95Seconds: null },
  metricsDir,
  attempt,
}) {
  const event = timestamp(eventAt, "workflow event");
  const gate = timestamp(gateAt, "gate assertion");
  if (!["pr", "release"].includes(profile))
    throw new Error("Missing or invalid timing profile");
  if (!required.includes(classifier))
    throw new Error("Missing required classifier");

  // Reusable workflow jobs carry the caller's display name as a prefix. Scope
  // every lookup to the same invocation so another matrix cannot fill a hole.
  const classifiers = jobs.filter(
    ({ name }) => name === classifier || name.endsWith(` / ${classifier}`),
  );
  if (classifiers.length !== 1)
    throw new Error(
      `Expected one ${classifier} job, found ${classifiers.length}. ${retryAdvice}`,
    );
  const prefix = classifiers[0].name.slice(0, -classifier.length);
  const measured = required
    .map((name) => {
      const matches = jobs.filter((job) => job.name === prefix + name);
      if (matches.length !== 1)
        throw new Error(
          `Expected one ${name} job, found ${matches.length}. ${retryAdvice}`,
        );
      const [job] = matches;
      const start = timestamp(job.started_at, `${name} start`);
      const end = timestamp(job.completed_at, `${name} completion`);
      if (start < event || end < start || end > gate)
        throw new Error(`Inconsistent timestamps for ${name}`);
      return {
        name,
        conclusion: job.conclusion ?? "missing",
        ...stepDurations(job.steps),
        startedAt: job.started_at,
        completedAt: job.completed_at,
        seconds: (end - start) / 1000,
      };
    })
    .sort((left, right) => right.seconds - left.seconds);

  const firstStart = Math.min(
    ...measured.map(({ startedAt }) => Date.parse(startedAt)),
  );
  const executionSeconds = (gate - firstStart) / 1000;
  return {
    ok:
      measured.every((job) => job.conclusion === "success") &&
      (profile === "release" || executionSeconds <= budgetSeconds),
    profile,
    budgetSeconds: profile === "pr" ? budgetSeconds : null,
    eventAt,
    firstRequiredStart: new Date(firstStart).toISOString(),
    gateAt,
    queueSeconds: (firstStart - event) / 1000,
    executionSeconds,
    eventToGateSeconds: (gate - event) / 1000,
    jobs: measured,
    history,
    shardBalance: shardBalance(measured),
    electronLaunches: launchSummary(metricsDir, required, attempt),
  };
}

export function renderSummary(report) {
  if (report.error) return `Timing unavailable: ${report.error}`;
  const status =
    report.profile === "release"
      ? "release (informational)"
      : report.executionSeconds <= budgetSeconds
        ? "within the 600 s PR budget"
        : "exceeds the 600 s PR budget";
  const history = report.history;
  const balance = report.shardBalance;
  const launches = report.electronLaunches;
  return [
    `Execution: **${report.executionSeconds} s**, ${status}.`,
    `Initial runner queue: ${report.queueSeconds} s. Event to gate: ${report.eventToGateSeconds} s (informational).`,
    "",
    `Historical event-to-completed-gate P95 (informational, target 600 s): ${history.p95Seconds === null ? history.status : history.p95Seconds + " s"} (sample size: ${history.sampleSize ?? "unavailable"}).`,
    balance
      ? `Desktop shards: median ${balance.medianSeconds} s, maximum deviation ${balance.maxDeviationPercent}%; outside ±20%: ${balance.outsideTarget.join(", ") || "none"}.`
      : "Desktop PR shard balance: not applicable.",
    launches.expectedJobs
      ? `Electron launches (${launches.complete ? "complete" : "partial or unavailable"}; ${launches.observedJobs}/${launches.expectedJobs} jobs observed): ${launches.total ?? "unavailable"} total, ${launches.isolated ?? "—"} isolated, ${launches.reusable ?? "—"} reusable across ${launches.workerAttempts ?? "—"} reusable worker attempts.`
      : "Electron launches: no desktop E2E jobs selected.",
    "",
    "| Selected job (slowest first) | Result | Wall seconds | Setup steps (s) | Test steps (s) |",
    "| --- | --- | ---: | ---: | ---: |",
    ...report.jobs.map(
      ({ name, conclusion, seconds, setupSeconds, testSeconds }) =>
        `| ${name} | ${conclusion} | ${seconds} | ${setupSeconds ?? "—"} | ${testSeconds ?? "—"} |`,
    ),
  ].join("\n");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  let report;
  try {
    const jobs = JSON.parse(readFileSync(process.argv[2], "utf8"));
    const required = JSON.parse(process.env.REQUIRED_JOB_NAMES);
    let history;
    if (process.env.RUNNER_TEMP) {
      try {
        history = JSON.parse(
          readFileSync(
            join(process.env.RUNNER_TEMP, "ci-history.json"),
            "utf8",
          ),
        );
      } catch {
        /* Optional history. */
      }
    }
    report = checkBudget({
      history,
      attempt: process.env.GITHUB_RUN_ATTEMPT,
      metricsDir:
        process.env.RUNNER_TEMP && join(process.env.RUNNER_TEMP, "ci-metrics"),
      jobs,
      required,
      profile: process.env.PROFILE,
      eventAt: process.env.EVENT_AT,
      gateAt: new Date().toISOString(),
    });
  } catch (error) {
    report = {
      ok: false,
      error: `${error.message}${Number(process.env.GITHUB_RUN_ATTEMPT) > 1 && !error.message.includes(retryAdvice) ? ". " + retryAdvice : ""}`,
    };
  }
  const json = JSON.stringify(report);
  console.log(json);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## CI timing\n\n${renderSummary(report)}\n\n<details><summary>Timing JSON</summary>\n\n\`\`\`json\n${json}\n\`\`\`\n</details>\n`,
    );
  }
  if (!report.ok) process.exitCode = 1;
}
