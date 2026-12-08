import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Specific rules precede broader rules. Unknown paths select all surfaces.
export const PATH_RULES = [
  { pattern: /^packages\/api\//, surfaces: ["api", "desktop"] },
  {
    pattern: /^packages\/desktop\//,
    qualifier: /(?:license|licensing)/i,
    surfaces: ["api", "desktop"],
  },
  { pattern: /^packages\/desktop\//, surfaces: ["desktop"] },
  { pattern: /^packages\/website\//, surfaces: ["website"] },
  { pattern: /^(?:docs\/.*|[^/]+)\.[mM][dD]$/, surfaces: [] },
];

const noSurfaces = () => ({
  desktop: false,
  api: false,
  website: false,
  shared: false,
  all: false,
});
const allSurfaces = () => ({
  desktop: true,
  api: true,
  website: true,
  shared: true,
  all: true,
});

export function classifyChanges(
  input,
  { missingBase = false, nul = false } = {},
) {
  if (missingBase || typeof input !== "string") return allSurfaces();
  if (nul && input !== "" && !input.endsWith("\0")) return allSurfaces();

  const delimiter = nul ? "\0" : "\n";
  const paths = input.split(delimiter);
  if (paths.at(-1) === "") paths.pop();
  const selected = noSurfaces();

  for (const path of paths) {
    if (
      path !== path.trim() ||
      /[\u0000-\u001f\u007f\ufffd\\]/u.test(path) ||
      path.split("/").some((segment) => ["", ".", ".."].includes(segment))
    ) {
      return allSurfaces();
    }

    const rule = PATH_RULES.find(
      ({ pattern, qualifier }) =>
        pattern.test(path) && (!qualifier || qualifier.test(path)),
    );
    if (!rule) return allSurfaces();
    for (const surface of rule.surfaces) selected[surface] = true;
  }

  return selected;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  if (args.some((arg) => !["--missing-base", "--nul"].includes(arg))) {
    throw new Error("Usage: classify-changes.mjs [--missing-base] [--nul]");
  }

  const result = classifyChanges(readFileSync(0, "utf8"), {
    missingBase: args.includes("--missing-base"),
    nul: args.includes("--nul"),
  });
  console.log(JSON.stringify(result));
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(result)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
    );
  }
}
