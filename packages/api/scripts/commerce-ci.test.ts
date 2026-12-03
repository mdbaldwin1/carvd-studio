import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { expect, it } from "vitest";

it("gates commerce on disposable PostgreSQL, API e2e and production browser privacy checks", () => {
  const file = readFileSync(
    resolve(__dirname, "../../../.github/workflows/test.yml"),
    "utf8",
  );
  const { jobs } = parse(file);
  const api = jobs["api-tests"];
  expect(api.services.postgres.image).toMatch(/^postgres:/);
  expect(api.env.TEST_DATABASE_URL).toMatch(/127\.0\.0\.1.*_test/);
  expect(api.steps.map((s: { run?: string }) => s.run)).toContain(
    "npm run test:e2e --workspace=@carvd/api",
  );
  const privacy = jobs["website-commerce-privacy"];
  expect(privacy.steps.map((s: { run?: string }) => s.run).join(" ")).toMatch(
    /protected-shell\.spec\.ts/,
  );
  expect(JSON.stringify(privacy)).toContain("analytics.spec.ts");
  expect(JSON.stringify([api, privacy])).not.toContain("secrets.");
});

it("documents the recovery gate for both missing and unfulfilled original Stripe intents", () => {
  const runbook = readFileSync(
    resolve(__dirname, "../../../docs/runbooks/stripe-commerce-cutover.md"),
    "utf8",
  );
  expect(runbook).toContain("Snapshot before the purchase intent");
  expect(runbook).toContain(
    "Snapshot after intent creation but before fulfillment",
  );
  expect(runbook).toMatch(/audited reissuance/i);
  expect(runbook).toMatch(/before enabling Stripe redelivery/i);
});
