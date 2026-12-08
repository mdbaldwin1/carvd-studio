import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const budgetSeconds = 600;
const classifier = "Classify Changes";

function timestamp(value, label) {
  const time = Date.parse(value);
  if (typeof value !== "string" || !Number.isFinite(time)) {
    throw new Error(`Missing or invalid timestamp for ${label}`);
  }
  return time;
}

export function checkBudget({ eventAt, gateAt, profile, required, jobs }) {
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
      `Expected one ${classifier} job, found ${classifiers.length}`,
    );
  const prefix = classifiers[0].name.slice(0, -classifier.length);
  const measured = required
    .map((name) => {
      const matches = jobs.filter((job) => job.name === prefix + name);
      if (matches.length !== 1)
        throw new Error(`Expected one ${name} job, found ${matches.length}`);
      const [job] = matches;
      const start = timestamp(job.started_at, `${name} start`);
      const end = timestamp(job.completed_at, `${name} completion`);
      if (start < event || end < start || end > gate)
        throw new Error(`Inconsistent timestamps for ${name}`);
      return {
        name,
        conclusion: job.conclusion ?? "missing",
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
  return [
    `Execution: **${report.executionSeconds} s**, ${status}.`,
    `Initial runner queue: ${report.queueSeconds} s. Event to gate: ${report.eventToGateSeconds} s (informational).`,
    "",
    "| Selected job (slowest first) | Result | Seconds |",
    "| --- | --- | ---: |",
    ...report.jobs.map(
      ({ name, conclusion, seconds }) =>
        `| ${name} | ${conclusion} | ${seconds} |`,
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
    report = checkBudget({
      jobs,
      required,
      profile: process.env.PROFILE,
      eventAt: process.env.EVENT_AT,
      gateAt: new Date().toISOString(),
    });
  } catch (error) {
    report = { ok: false, error: error.message };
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
