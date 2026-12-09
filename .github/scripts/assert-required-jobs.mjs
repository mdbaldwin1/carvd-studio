import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import desktopShard from "../../packages/desktop/scripts/desktop-shard.cjs";

const { RELEASE_MACOS_SHARDS } = desktopShard;

function shardIndices(input = process.env.DESKTOP_SHARDS) {
  const count = Number(input || 6);
  if (!Number.isInteger(count) || count < 1 || count > 256) {
    throw new Error("desktop_shards must be an integer from 1 to 256");
  }
  return Array.from({ length: count }, (_, index) => index + 1);
}

const releaseMacosShards = shardIndices(RELEASE_MACOS_SHARDS);

export function requiredJobs(classifierResult, outputs) {
  if (classifierResult !== "success") {
    throw new Error(
      `changes: expected success, got ${classifierResult || "missing"}`,
    );
  }
  const flags = ["desktop", "api", "website", "shared", "all"];
  for (const flag of flags) {
    if (!["true", "false"].includes(outputs?.[flag])) {
      throw new Error(`changes: missing or invalid ${flag} classification`);
    }
  }
  if (!["pr", "release"].includes(outputs.profile)) {
    throw new Error("changes: missing or invalid profile");
  }
  if (
    ((outputs.profile === "release" ||
      outputs.shared === "true" ||
      outputs.all === "true") &&
      !flags.every((flag) => outputs[flag] === "true")) ||
    (outputs.api === "true" && outputs.desktop !== "true")
  ) {
    throw new Error("changes: inconsistent surface classification");
  }

  const release = outputs.profile === "release";
  const desktop = release || outputs.desktop === "true";
  const website = release || outputs.website === "true";
  const shards = desktop && !release ? shardIndices() : [];
  return {
    "api-tests":
      release || outputs.api === "true"
        ? ["API Lint, Types & PostgreSQL Tests"]
        : [],
    "unit-tests": desktop ? ["Unit & Integration Tests"] : [],
    "desktop-pr-e2e": shards.map(
      (index) => `Linux E2E shard ${index} of ${shards.length}`,
    ),
    "desktop-release-e2e": release
      ? ["ubuntu-latest", "windows-latest"].map((os) => `E2E Tests (${os})`)
      : [],
    "desktop-release-macos-e2e": release
      ? releaseMacosShards.map(
          (index) =>
            `macOS E2E shard ${index} of ${releaseMacosShards.length}`,
        )
      : [],
    "desktop-release-macos-gate": release ? ["E2E Tests (macos-latest)"] : [],
    "linux-package": desktop ? ["Linux Package Smoke Test"] : [],
    lint: desktop || website ? ["Lint & Type Check"] : [],
    "website-tests": website ? ["Website Unit Tests"] : [],
    "website-e2e": website ? ["Website E2E Tests"] : [],
    "website-commerce-privacy": website
      ? ["Website Commerce & Privacy Boundary"]
      : [],
  };
}

function assertResults(required, results) {
  const lines = ["Required job results:"];
  const blocked = [];
  for (const [job, names] of Object.entries(required)) {
    const expected = names.length ? "success" : "skipped";
    const actual = results?.[job] ?? "missing";
    lines.push(`- ${job}: ${actual} (expected ${expected})`);
    if (actual !== expected) blocked.push(job);
  }
  if (blocked.length) {
    lines.push(`Blocking jobs: ${blocked.join(", ")}`);
    throw new Error(lines.join("\n"));
  }
  return lines.join("\n");
}

export function assertRequiredJobs(classifierResult, outputs, results) {
  return assertResults(requiredJobs(classifierResult, outputs), results);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv[2] === "--shard-indices") {
    console.log(JSON.stringify(shardIndices()));
    process.exit(0);
  }
  let summary;
  try {
    const outputs = JSON.parse(process.env.CLASSIFIER_OUTPUTS || "{}");
    const selected = requiredJobs(process.env.CLASSIFIER_RESULT, outputs);
    if (process.env.GITHUB_OUTPUT) {
      const names = ["Classify Changes", ...Object.values(selected).flat()];
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `required_job_names=${JSON.stringify(names)}\n`,
      );
    }
    summary = assertResults(
      selected,
      JSON.parse(process.env.JOB_RESULTS || "{}"),
    );
    console.log(summary);
  } catch (error) {
    summary = error.message;
    console.error(summary);
    process.exitCode = 1;
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## Validation gate\n\n${summary}\n`,
    );
  }
}
