# Faster Exhaustive Release Validation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce exhaustive release validation latency by matching macOS job count to available Intel runners and parallelizing cases inside each job.

**Architecture:** The reusable test workflow will schedule five weighted Intel macOS jobs, each with two Playwright workers. Shared shard metadata and executable tests will keep workflow requirements, inventory coverage, and documentation aligned.

**Tech Stack:** GitHub Actions YAML, Node.js test runner, Playwright, Vitest.

**Spec:** `docs/superpowers/plans/2026-12-09-release-validation-speed-design.md`

## Global Constraints

- Preserve every release E2E test on `macos-15-intel`.
- Preserve Linux and Windows exhaustive release validation.
- Preserve the 4x hosted Intel timeout multiplier and failure diagnostics.
- Feature branch targets `develop`; no direct push to `develop` or `main`.

## Review Focus

- A spec must not disappear or appear twice when the shard count changes; the inventory contract tests exact union and uniqueness.
- Required-job validation must reject a missing macOS shard; assertions derive names from the shared five-shard count.
- The workflow must not accidentally apply two workers to PR or non-macOS jobs; workflow tests inspect the macOS release command only.
- Parallel execution must not break the largest assigned shard; run that real shard locally with two workers.
- Documentation and observations must report the new five-worker topology rather than the old twelve-worker topology.

---

### Task 1: Five-shard exhaustive inventory contract

**Files:**

- Modify: `packages/desktop/scripts/desktop-shard.cjs`
- Modify: `packages/desktop/scripts/desktop-shard.node-test.cjs`
- Modify: `.github/scripts/assert-required-jobs.mjs`
- Modify: `.github/scripts/assert-required-jobs.test.mjs`
- Modify: `.github/scripts/ci-observations.test.mjs`

**Interfaces:**

- Produces: exported `RELEASE_MACOS_SHARDS = 5` and five exhaustive weighted shard assignments.
- Consumes: existing `weightedSpecs(index, files, costs, count)` behavior.

- [ ] **Step 1: Write failing tests** requiring five release shards, exact inventory union/uniqueness, and five required macOS job names.
- [ ] **Step 2: Run tests and verify they fail against the twelve-shard contract.**
- [ ] **Step 3: Export and consume `RELEASE_MACOS_SHARDS = 5`; update observation fixtures.**
- [ ] **Step 4: Run the Node contract tests and verify they pass.**
- [ ] **Step 5: Commit with `test: align release shards with mac capacity`.**

### Task 2: Two-worker macOS release execution

**Files:**

- Modify: `.github/workflows/test.yml`
- Modify: `packages/website/tests/releaseWorkflow.test.ts`
- Modify: `docs/ci-performance.md`
- Modify: `CHANGELOG.md`

**Interfaces:**

- Consumes: the five-shard contract from Task 1.
- Produces: five `macos-15-intel` jobs running their weighted assignments with `--workers=2`.

- [ ] **Step 1: Write failing workflow tests** requiring matrix `[1, 2, 3, 4, 5]`, `--workers=2`, and unchanged timeout/diagnostic behavior.
- [ ] **Step 2: Run the workflow tests and verify they fail against the current command.**
- [ ] **Step 3: Update the workflow, CI documentation, and `[Unreleased]` changelog entry.**
- [ ] **Step 4: Run workflow and CI contract tests.**
- [ ] **Step 5: Run the heaviest five-shard assignment with two workers, then scoped desktop and website checks.**
- [ ] **Step 6: Commit with `perf: reduce exhaustive release latency`.**

## Self-review

- Spec coverage: both measured causes—runner waves and the one-worker critical path—map to Tasks 1 and 2.
- Step scan: each task has a red test, minimal implementation, green verification, and commit boundary.
- Type consistency: the shared exported shard count is consumed by Node contracts; YAML remains verified by parsed workflow tests.
- Review focus: inventory, required jobs, command scope, real parallel execution, and documentation each have an owning check.
- Proportion: two tasks cover one scheduling change without refactoring unrelated CI.
