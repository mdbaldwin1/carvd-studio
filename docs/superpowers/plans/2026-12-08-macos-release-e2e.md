# macOS Release E2E Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make exhaustive Intel macOS release validation reliable and reduce its wall time from 3.5 hours to a bounded parallel run without dropping tests or weakening flaky-test enforcement.

**Architecture:** Keep the existing disposable licensing fixture and one Playwright worker per process. Scale only the explicit test budgets on slow hosted macOS, make canvas drags prove that the requested interaction session started, and partition the complete macOS inventory into the same six weighted whole-spec shards already proven for Linux PR validation. A lightweight aggregate job retains the protected `E2E Tests (macos-latest)` check name and succeeds only when every macOS shard succeeds.

**Tech Stack:** GitHub Actions, Playwright, Electron, Node.js test runner, Vitest, TypeScript.

**Spec:** `docs/ci-performance.md`

## Global Constraints

- Preserve the complete Electron test inventory on Ubuntu, macOS, and Windows releases.
- Preserve `failOnFlakyTests` in CI and the release gate; retries remain diagnostic, not success.
- Keep one Playwright worker per CI shard and a separate disposable licensing fixture per shard.
- Keep PR validation under its existing ten-minute budget; this change affects only release macOS execution.
- Keep the protected `E2E Tests (macos-latest)` check context available through a stable aggregate release job.

## Review Focus

- Invalid timeout multipliers must fall back to one instead of producing zero, negative, infinite, or `NaN` budgets; Task 1 tests these inputs.
- A resize or rotate drag that misses its handle must fail at interaction startup, not silently complete with unchanged state; Task 1 exercises both expected session kinds.
- Every macOS shard must receive a disjoint subset whose union is the full inventory; Task 2 runs the existing weighted-shard coverage test.
- A single macOS shard failure must make the aggregate release E2E job fail and block publication; Task 2 validates the workflow dependency contract.
- Metrics and Playwright artifacts from concurrent macOS shards must have unique names and paths; Task 2 asserts shard-qualified artifact configuration.

---

### Task 1: Make slow-host budgets and canvas drags deterministic

**Files:**

- Create: `packages/desktop/scripts/e2e-timeout.cjs`
- Create: `packages/desktop/scripts/e2e-timeout.node-test.cjs`
- Modify: `packages/desktop/playwright.config.ts`
- Modify: `packages/desktop/tests/e2e/custom-cuts-hands-on-qa.spec.ts`
- Modify: `packages/desktop/tests/e2e/part-cuts-lifecycle.spec.ts`
- Modify: `packages/desktop/tests/e2e/helpers/electron-app.ts`
- Modify: `packages/desktop/tests/e2e/canvas-handle-interactions.spec.ts`

**Interfaces:**

- Produces: `scaleE2ETimeout(milliseconds: number, multiplier?: string): number` and `dragCanvas(..., expectedSessionKind?: 'move' | 'resize' | 'rotate')`.
- Consumes: `CARVD_E2E_TIMEOUT_MULTIPLIER`, set only by the slow macOS release shards in Task 2.

- [ ] **Step 1: Write failing timeout tests**

Add Node tests proving a multiplier of `4` scales `120000` to `480000`, while missing, fractional, zero, negative, nonnumeric, and values above `4` fall back to `1`.

- [ ] **Step 2: Run the timeout tests and verify RED**

Run: `node --test packages/desktop/scripts/e2e-timeout.node-test.cjs`

Expected: FAIL because `e2e-timeout.cjs` does not exist.

- [ ] **Step 3: Update the canvas E2E calls before the helper**

Pass `resize` for both resize scenarios and `rotate` for grab-handle rotation.

- [ ] **Step 4: Run desktop typecheck and verify RED**

Run: `npm run typecheck --workspace=@carvd/desktop`

Expected: FAIL because `dragCanvas` does not yet accept the expected interaction kind.

- [ ] **Step 5: Implement the timeout scaler and condition-based drag startup**

Scale the Playwright default and the existing explicit long-test budgets. When an expected session kind is supplied, poll `useInteractionStore.activeSession.kind` immediately after pointer-down before sending movement.

- [ ] **Step 6: Verify GREEN**

Run: `node --test packages/desktop/scripts/e2e-timeout.node-test.cjs && npm run typecheck --workspace=@carvd/desktop && npm run test:e2e --workspace=@carvd/desktop -- tests/e2e/canvas-handle-interactions.spec.ts --reporter=line`

Expected: timeout tests pass, typecheck passes, and all four canvas E2E tests pass.

- [ ] **Step 7: Commit**

Commit: `fix: stabilize slow macOS e2e interactions`

### Task 2: Shard exhaustive macOS release validation

**Files:**

- Modify: `packages/website/tests/releaseWorkflow.test.ts`
- Modify: `.github/scripts/assert-required-jobs.test.mjs`
- Modify: `.github/scripts/assert-required-jobs.mjs`
- Modify: `.github/workflows/test.yml`

**Interfaces:**

- Consumes: `test:e2e:shard`, `--weighted-shard=N/6`, and `CARVD_E2E_TIMEOUT_MULTIPLIER=4`.
- Produces: six uniquely named macOS matrix checks, a stable `E2E Tests (macos-latest)` aggregate gate, and unchanged full Ubuntu and Windows checks.

- [ ] **Step 1: Write failing workflow contract tests**

Require one full Ubuntu entry, one full Windows entry, six Intel macOS shard entries, unique shard artifact names/paths, the weighted-shard command, multiplier `4`, and all six expected macOS check names.

- [ ] **Step 2: Run workflow tests and verify RED**

Run: `npm test --workspace=@carvd/website -- --run tests/releaseWorkflow.test.ts && node --test .github/scripts/assert-required-jobs.test.mjs`

Expected: FAIL because the release matrix still contains one unsharded macOS job.

- [ ] **Step 3: Implement the release matrix and gate contract**

Preserve full Ubuntu/Windows runs, and run six weighted macOS shards with one worker and isolated output/artifact paths. Add an `always()` aggregate job named `E2E Tests (macos-latest)` that explicitly rejects a non-success shard result; require both release E2E job families in `PR Gate` so any shard failure blocks publication.

- [ ] **Step 4: Verify GREEN and inventory coverage**

Run: `npm test --workspace=@carvd/website -- --run tests/releaseWorkflow.test.ts && node --test .github/scripts/*.test.mjs packages/desktop/scripts/desktop-shard.node-test.cjs packages/desktop/scripts/license-e2e-build.node-test.cjs`

Expected: all workflow/script contracts pass and every Electron test is assigned exactly once across six shards.

- [ ] **Step 5: Commit**

Commit: `perf: shard exhaustive macos release tests`

### Task 3: Document, validate, review, and release

**Files:**

- Modify: `docs/ci-performance.md`
- Modify: `CHANGELOG.md`

**Interfaces:**

- Consumes: Tasks 1 and 2 behavior and hosted workflow contract.
- Produces: operator documentation, release note, verified hotfix branch, PR to `main`, successful v1.3.5 release, and subsequent `main` to `develop` sync.

- [ ] **Step 1: Update documentation and changelog**

Document six macOS release shards, scaled slow-host budgets, unique artifacts, and reproduction commands. Add an `[Unreleased]` fixed/performance entry.

- [ ] **Step 2: Run repository validation**

Run the desktop and website lint, typecheck, and unit suites; run all CI script contracts; parse both workflow YAML files; rerun the focused canvas E2E spec.

- [ ] **Step 3: Commit**

Commit: `docs: document macos release sharding`

- [ ] **Step 4: Whole-branch review**

Generate the review package, obtain a fresh-context code review, and resolve every Critical or Important finding through RED-to-GREEN tests.

- [ ] **Step 5: Publish through protected workflow**

Push the hotfix branch, open a PR to `main`, wait for required checks, squash merge, monitor the Release workflow, verify the `v1.3.5` tag/assets, and confirm the automatic `main` to `develop` sync.

- [ ] **Step 6: Clean verified stale state**

Archive/remove only clean completed worktrees and branches. Preserve `codex/custom-cuts-release` until its unmerged analytics-plan commit is reviewed separately.
