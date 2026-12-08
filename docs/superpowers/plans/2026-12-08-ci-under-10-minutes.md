# CI Under Ten Minutes Implementation Plan

> **For Codex:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan one bead at a time. Each bead gets its own branch/worktree and PR; rebase onto current `develop` before opening the PR.

**Goal:** Make the required Carvd Studio pull-request gate finish within a hard ten-minute execution budget while retaining exhaustive Linux, macOS, and Windows validation for releases and materially reducing Electron relaunches in the full suite.

**Architecture:** Convert the test workflow into explicit `pr` and `release` profiles, classify PR changes, run relevant checks behind one stable aggregate gate, and shard desktop PR E2E into self-contained Linux jobs. Separately add a test-only reset contract and worker-scoped Electron fixture, then migrate only safe spec families; lifecycle-sensitive specs remain isolated. Release owns one unconditional full validation matrix.

**Tech Stack:** GitHub Actions reusable workflows, Node.js scripts and `node:test`, Playwright/Electron, Vitest, TypeScript, npm workspaces, Beads.

**Design spec:** `docs/superpowers/specs/2026-12-08-ci-under-10-minutes-design.md`

---

## Task 1: Bead 1 — Deterministic PR classification and workflow contract

**Files:**

- Create: `.github/scripts/classify-changes.mjs`
- Create: `.github/scripts/classify-changes.test.mjs`
- Create: `.github/scripts/assert-required-jobs.mjs`
- Create: `.github/scripts/assert-required-jobs.test.mjs`
- Modify: `.github/workflows/test.yml`
- Modify: `.github/workflows/release.yml`
- Modify: `CHANGELOG.md`

### Step 1: Write failing classifier tests

Cover desktop-only, website-only, API/licensing (API + desktop), root lockfile/shared/workflow (all), docs-only (no surface), unknown path (all), and missing base (all). Accept a newline-delimited path list so the logic is locally testable without GitHub.

Run: `node --test .github/scripts/classify-changes.test.mjs`
Expected: FAIL because the classifier does not exist.

### Step 2: Implement the smallest deterministic classifier

Emit JSON and GitHub outputs for `desktop`, `api`, `website`, `shared`, and `all`. Keep path rules centralized and exported for tests. Treat ambiguous input as all surfaces.

Run: `node --test .github/scripts/classify-changes.test.mjs`
Expected: PASS.

### Step 3: Write failing aggregate-gate truth-table tests

Cover selected success, intentionally skipped unselected job, selected failure, selected cancellation, selected missing result, and classifier failure. The assertion script must exit nonzero for every fail-closed case.

Run: `node --test .github/scripts/assert-required-jobs.test.mjs`
Expected: FAIL because the assertion script does not exist.

### Step 4: Implement the gate assertion

Make the script consume classifier outputs and an explicit result map. Produce a readable summary that names the blocking job. Do not infer success from absence.

Run: `node --test .github/scripts/assert-required-jobs.test.mjs`
Expected: PASS.

### Step 5: Refactor workflows to the explicit contract

In `test.yml`:

- add `workflow_call` inputs `profile` (`pr`/`release`) and `desktop_shards` (default `4`);
- make direct PR events use the PR profile and manual dispatch default to release;
- remove `push` triggers;
- add PR/ref concurrency with `cancel-in-progress: true`;
- add a lightweight change job using PR base/head with full history sufficient for merge-base computation;
- apply path selection only to PR jobs;
- make every fast suite unconditional for release;
- add `PR Gate` with `if: always()` and explicit job results.

In `release.yml`, call `test.yml` exactly once with `profile: release`; retain exhaustive validation and packaging dependencies.

Run: `node --test .github/scripts/*.test.mjs`
Expected: PASS.

Run: `npx prettier --check .github/workflows/test.yml .github/workflows/release.yml`
Expected: PASS (or use the repository's YAML validation command if configured).

### Step 6: Review and commit

Inspect workflow event combinations manually: PR to `develop`, hotfix PR to `main`, push to `main`, release manual dispatch, test manual dispatch. Confirm a main push starts Release but no standalone duplicate Test run.

Commit: `perf: add change-aware pull request gate`

**Review focus:** branch-protection truth table, fail-closed change detection, release coverage, duplicate-trigger removal.

---

## Task 2: Bead 2 — Self-contained Linux desktop shards and timing enforcement

**Files:**

- Modify: `packages/desktop/scripts/test-license-flow.cjs`
- Modify: `packages/desktop/scripts/license-e2e-build.node-test.cjs`
- Modify: `packages/desktop/playwright.config.ts`
- Modify: `packages/desktop/package.json`
- Create: `.github/scripts/check-ci-budget.mjs`
- Create: `.github/scripts/check-ci-budget.test.mjs`
- Modify: `.github/workflows/test.yml`
- Modify: `CHANGELOG.md`

### Step 1: Write failing runner argument/report tests

Extend Node tests to prove `test-license-flow.cjs` forwards Playwright `--shard=N/M`, reporter/output arguments, and does not discard existing headed/debug arguments. Prove distinct shard report paths are accepted.

Run: `node --test packages/desktop/scripts/license-e2e-build.node-test.cjs`
Expected: FAIL on the new assertions.

### Step 2: Implement transparent Playwright argument forwarding

Keep each invocation responsible for its own ephemeral PostgreSQL/HTTPS fixture, Ed25519 keypair, embedded public key/API URL, build, and cleanup. Do not create or consume a shared Electron build artifact.

Run: `node --test packages/desktop/scripts/license-e2e-build.node-test.cjs packages/desktop/scripts/license-runner.node-test.cjs`
Expected: PASS.

### Step 3: Write failing timing-budget tests

Model event time, first selected job start, gate time, missing timestamp, selected slow job, and external queue delay. Assert the hard clock excludes queue time, the informational event clock includes it, and missing required timing data fails closed.

Run: `node --test .github/scripts/check-ci-budget.test.mjs`
Expected: FAIL because the budget checker does not exist.

### Step 4: Implement the budget checker

Consume normalized job timestamps/results and emit machine-readable JSON plus a Markdown summary. Fail when execution exceeds 600 seconds; report event-to-gate latency separately. Show the slowest selected jobs.

Run: `node --test .github/scripts/check-ci-budget.test.mjs`
Expected: PASS.

### Step 5: Add the sharded PR matrix

For desktop-impacting PRs, generate four Linux shard entries and run `--shard=N/4`; give each selected shard an eight-minute timeout. Use unique blob-report/output/artifact names and upload raw reports and failure diagnostics under `if: always()`. For release, retain one complete E2E entry per OS (Linux, macOS, Windows), not four copies of every OS.

Give `PR Gate` read-only Actions permission, fetch the current run's timestamps through the Actions API, and invoke the budget checker after required-job truth evaluation.

Run: `node --test .github/scripts/*.test.mjs packages/desktop/scripts/license-e2e-build.node-test.cjs packages/desktop/scripts/license-runner.node-test.cjs`
Expected: PASS.

### Step 6: Local shard smoke and commit

Run one representative local shard through the real wrapper:
`npm run test:e2e --workspace=@carvd/desktop -- --shard=1/4`
Expected: PASS with the local fixture, build, and cleanup completing normally.

Commit: `perf: shard desktop pull request tests`

**Review focus:** isolated cryptographic fixture per shard, report retention, eight-minute timeout behavior, hard-clock definition, release matrix unchanged.

---

## Task 3: Bead 3 — Test-only Electron reset contract and reusable fixture

**Files:**

- Modify: `packages/desktop/src/main/index.ts`
- Modify: `packages/desktop/src/main/testProfile.ts`
- Modify: `packages/desktop/src/preload/index.ts`
- Modify: `packages/desktop/src/preload/index.test.ts`
- Modify: `packages/desktop/src/renderer/src/types/electron.d.ts`
- Create: `packages/desktop/tests/e2e/helpers/reusable-electron-app.ts`
- Create: `packages/desktop/tests/e2e/reusable-electron-reset.spec.ts`
- Modify: `packages/desktop/tests/e2e/helpers/electron-app.ts`
- Modify: `CHANGELOG.md`

### Step 1: Write failing main/preload exposure tests

Assert the reset IPC is registered and exposed only with the authenticated test profile/test mode, is absent from production surface, and returns a typed reset result.

Run: `npm run test:unit --workspace=@carvd/desktop`
Expected: FAIL on missing reset API.

### Step 2: Implement the guarded reset channel

Add a test-only IPC path that rejects non-test profiles. The renderer-side automation hook must reset project, selection, camera, interaction, UI, snapping, assembly editing, license-test state, custom-cut editing, test-created library/project data, modal/dialog state, and extra windows. Return proof of the baseline instead of silently relaunching.

Run: `npm run test:unit --workspace=@carvd/desktop`
Expected: PASS.

### Step 3: Write failing E2E reset-contract tests

In one Electron process, contaminate representative persisted and in-memory state, create an extra window/dialog where supported, invoke reset, and assert blank-project baseline, no extra windows, clean stores, and stable profile. Add a negative case where reset cannot prove cleanup and must fail.

Run: `npm run test:e2e --workspace=@carvd/desktop -- reusable-electron-reset.spec.ts`
Expected: FAIL before the reusable fixture is implemented.

### Step 4: Implement worker-scoped fixture

Launch once per Playwright worker attempt, reset before each test, and close once after the worker. Record launch count for CI metrics. Never catch reset failure by relaunching.

Run: `npm run test:e2e --workspace=@carvd/desktop -- reusable-electron-reset.spec.ts`
Expected: PASS and launch-count assertion equals one.

### Step 5: Verify production exclusion and commit

Run:

- `npm run lint --workspace=@carvd/desktop`
- `npm run typecheck --workspace=@carvd/desktop`
- `npm run test:unit --workspace=@carvd/desktop`
- `node --test packages/desktop/scripts/license-e2e-build.node-test.cjs`

Expected: all PASS; production build contains no callable reset bridge.

Commit: `perf: add reusable electron test fixture`

**Review focus:** production attack surface, deterministic reset proof, no hidden relaunch, persisted-state cleanup.

---

## Task 4: Bead 4 — Migrate safe Electron specs and enforce isolation policy

**Files:**

- Create: `packages/desktop/tests/e2e/helpers/electron-isolation-policy.ts`
- Create: `packages/desktop/tests/e2e/helpers/electron-isolation-policy.test.ts`
- Modify: safe `packages/desktop/tests/e2e/*.spec.ts` files selected from measured launch/runtime data
- Keep isolated: harness lifecycle, window/app behavior, updater/restart, quit lifecycle, recovery/autosave, analytics lifecycle, license/trial lifecycle, project-file lifecycle, native import/export, and native close/file-transaction rounds
- Modify: `CHANGELOG.md`

### Step 1: Write failing policy tests

Encode the denylist semantically and assert every E2E spec is classified as `reusable` or `isolated`, with the named lifecycle families forced isolated. Make new unclassified specs fail the policy test.

Run: `node --test packages/desktop/tests/e2e/helpers/electron-isolation-policy.test.ts`
Expected: FAIL before policy implementation/classification.

### Step 2: Implement policy and baseline launch metrics

Add explicit classifications and a command/report that counts expected Electron launches by spec/test. Record the pre-migration baseline in CI output, not a checked-in volatile number.

Run the policy test.
Expected: PASS.

### Step 3: Migrate safe families in small batches

Start with high-test-count renderer-only families (canvas transforms/selection/toolbar, properties/settings/templates, joinery/parts/custom cuts where they do not exercise native lifecycle). Replace per-test launch/close hooks with the reusable fixture. After each batch, run the changed specs twice and once in reversed/random order to expose contamination.

Run: `npm run test:e2e --workspace=@carvd/desktop -- <changed specs>`
Expected: PASS twice, launch count no more than once per worker attempt.

### Step 4: Run the complete desktop suite

Run: `npm test --workspace=@carvd/desktop`
Expected: PASS; isolated families retain their prior lifecycle behavior, and the timing/launch summary shows a material launch-count reduction.

### Step 5: Commit

Commit: `perf: reuse electron sessions in safe e2e specs`

**Review focus:** order independence, denylist integrity, launch-count evidence, no weakened assertions.

---

## Task 5: Bead 5 — Real-PR validation, tuning, and branch-protection rollout

**Files:**

- Modify: `.github/workflows/test.yml` only if measured tuning is required
- Create: `docs/ci-performance.md`
- Modify: `CHANGELOG.md`

### Step 1: Open a measurement PR against current `develop`

Rebase all completed work on current `origin/develop`. Push a feature branch and observe the complete required matrix without bypassing checks.

Expected: one `PR Gate`; no duplicate push Test workflow; desktop shards are self-contained; release profile is not invoked.

### Step 2: Validate the hard budget with GitHub timestamps

Confirm first-required-job-start to gate-ready is at most ten minutes. Record event-to-gate and queue time separately. If a shard exceeds eight minutes or shard durations differ by more than 20% from the median, increase shard count or balance spec assignment and rerun; do not relax the budget.

### Step 3: Validate release semantics without publishing a duplicate release

Use manual/reusable workflow validation on the commit to prove every fast suite is unconditional and Linux/macOS/Windows full Electron suites each run exactly once. Do not create a tag or publish artifacts solely for this test.

### Step 4: Update branch protection

After the stable `PR Gate` exists on both target branches, replace variable legacy required contexts with only `PR Gate`. Preserve review, conversation-resolution, and other non-CI protections. Verify a fresh PR cannot merge while `PR Gate` is pending or failed and can merge after it succeeds.

### Step 5: Document and commit

Document clocks, path mapping, profile behavior, artifact locations, how to run a shard locally, denylisted lifecycle classes, and how to investigate budget regressions.

Commit: `docs: document accelerated ci pipeline`

**Review focus:** measured <=10-minute execution, no protection gap, exhaustive release proof, operational clarity.

---

## Final verification

Run all repository-scoped checks required by `AGENTS.md` for touched packages, plus all new Node tests. Request code review and security review of the test-only IPC boundary. Merge each feature/hardening PR to `develop` by squash only after checks pass. Do not promote to `main` until the real PR measurement satisfies the hard budget and release-profile validation is exhaustive.
