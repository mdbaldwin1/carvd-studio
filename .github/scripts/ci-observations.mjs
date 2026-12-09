import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const sampleLimit = 20;
export function historySummary(runs, revision) {
  const latencies = [];
  for (const run of runs) {
    if (run.event !== "pull_request" || run.conclusion !== "success") continue;
    if (
      !run.jobs.some(
        (j) =>
          /^Linux E2E shard \d+ of \d+$/.test(j.name) &&
          j.conclusion === "success",
      )
    )
      continue;
    const gate = run.jobs.find(
      (j) => j.name === "PR Gate" && j.conclusion === "success",
    );
    if (
      !gate?.steps?.some(
        (s) => s.name === `Read workflow run and job timings (${revision})`,
      )
    )
      continue;
    const seconds =
      (Date.parse(gate.completed_at) - Date.parse(run.created_at)) / 1000;
    if (Number.isFinite(seconds) && seconds >= 0) latencies.push(seconds);
    if (latencies.length === sampleLimit) break;
  }
  const sampleSize = latencies.length;
  const available = sampleSize === sampleLimit;
  return {
    sampleSize,
    p95Seconds: available
      ? latencies.sort((a, b) => a - b)[Math.ceil(0.95 * sampleSize) - 1]
      : null,
    status: available ? "available" : "insufficient history",
  };
}

async function readHistory(revision) {
  // Bound optional API work on the PR critical path. A failed lookup makes the
  // sample unavailable instead of silently biasing it towards reachable runs.
  const signal = AbortSignal.timeout(15000);
  const api = async (path) => {
    const response = await fetch(
      `${process.env.GITHUB_API_URL}/repos/${process.env.GITHUB_REPOSITORY}/actions/${path}`,
      {
        signal,
        headers: {
          authorization: `Bearer ${process.env.GH_TOKEN}`,
          accept: "application/vnd.github+json",
        },
      },
    );
    if (!response.ok)
      throw new Error(`Actions history HTTP ${response.status}`);
    return response.json();
  };
  const { workflow_runs: runs } = await api(
    "workflows/test.yml/runs?event=pull_request&status=success&per_page=30&exclude_pull_requests=true",
  );
  const samples = [];
  for (let offset = 0; offset < runs.length; offset += 8) {
    const group = await Promise.all(
      runs.slice(offset, offset + 8).map(async (run) => {
        const jobs = [];
        for (let page = 1; ; page++) {
          const result = await api(
            `runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100&page=${page}`,
          );
          jobs.push(...result.jobs);
          if (result.jobs.length < 100 || jobs.length >= result.total_count)
            break;
        }
        return { ...run, jobs };
      }),
    );
    samples.push(...group);
    if (historySummary(samples, revision).sampleSize === sampleLimit) break;
  }
  return historySummary(samples, revision);
}

export function launchSummary(directory, required, attempt) {
  const expected = required.flatMap((name) => {
    const shard = /^Linux E2E shard (\d+) of \d+$/.exec(name);
    if (shard) return [`shard-${shard[1]}`];
    const macosShard = /^macOS E2E shard (\d+) of \d+$/.exec(name);
    if (macosShard) return [`macos-shard-${macosShard[1]}`];
    const release = /^E2E Tests \((ubuntu-latest|windows-latest)\)$/.exec(
      name,
    );
    if (release)
      return [release[1] === "ubuntu-latest" ? "ubuntu-24.04" : release[1]];
    return [];
  });
  let observedJobs = 0,
    isolated = 0,
    reusable = 0,
    workerAttempts = 0;
  for (const key of expected) {
    try {
      const artifact = `desktop-metrics-${key}-attempt-${attempt}`;
      const nested = join(directory, artifact);
      // download-artifact extracts a sole match directly into the destination.
      const dir = existsSync(nested) ? nested : directory;
      const launches = readFileSync(join(dir, artifact + ".log"), "utf8")
        .trim()
        .split("\n");
      if (launches.some((x) => x !== "isolated" && x !== "reusable")) continue;
      const reused = launches.filter((x) => x === "reusable").length;
      const workers = readdirSync(dir)
        .filter((f) => /^worker-\d+\.json$/.test(f))
        .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")).launches);
      if (
        workers.some((n) => !Number.isSafeInteger(n) || n < 1) ||
        workers.reduce((sum, n) => sum + n, 0) !== reused
      )
        continue;
      observedJobs++;
      isolated += launches.length - reused;
      reusable += reused;
      workerAttempts += workers.length;
    } catch {
      /* Missing or malformed metrics do not substitute zero launches. */
    }
  }
  return {
    observedJobs,
    expectedJobs: expected.length,
    total: observedJobs ? isolated + reusable : null,
    isolated: observedJobs ? isolated : null,
    reusable: observedJobs ? reusable : null,
    workerAttempts: observedJobs ? workerAttempts : null,
    complete: observedJobs === expected.length,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  let history;
  try {
    history = await readHistory(process.env.WORKFLOW_REVISION);
  } catch (error) {
    history = {
      status: "unavailable",
      sampleSize: null,
      p95Seconds: null,
      reason: error.message,
    };
  }
  writeFileSync(
    join(process.env.RUNNER_TEMP, "ci-history.json"),
    JSON.stringify(history),
  );
}
