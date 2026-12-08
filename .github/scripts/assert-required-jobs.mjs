import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const JOB_SURFACES = {
  "api-tests": ["api"],
  "unit-tests": ["desktop"],
  "e2e-tests": ["desktop"],
  "linux-package": ["desktop"],
  lint: ["desktop", "website"],
  "website-tests": ["website"],
  "website-e2e": ["website"],
  "website-commerce-privacy": ["website"],
};

export function assertRequiredJobs(classifierResult, outputs, results) {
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

  const lines = ["Required job results:"];
  const blocked = [];
  for (const [job, surfaces] of Object.entries(JOB_SURFACES)) {
    const selected =
      outputs.profile === "release" ||
      surfaces.some((surface) => outputs[surface] === "true");
    const expected = selected ? "success" : "skipped";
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

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  let summary;
  try {
    summary = assertRequiredJobs(
      process.env.CLASSIFIER_RESULT,
      JSON.parse(process.env.CLASSIFIER_OUTPUTS || "{}"),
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
