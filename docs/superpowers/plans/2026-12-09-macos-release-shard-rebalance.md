# macOS Release Shard Rebalance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebalance the five exhaustive Intel macOS jobs using measured hosted macOS durations while preserving exact coverage.

**Architecture:** Keep the existing whole-spec greedy partitioner for Linux PRs and give macOS an explicit per-test weight table selected by a new command argument. The release workflow opts into that table and keeps serial suites indivisible; PR/Linux behavior remains unchanged.

**Tech Stack:** Node.js CommonJS, Playwright, GitHub Actions YAML, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-09-macos-release-shard-rebalance-design.md`

## Global Constraints

- Five `macos-15-intel` jobs and two Playwright workers remain unchanged.
- Every discovered Electron case must appear exactly once across the five release shards.
- Existing `--weighted-shard` behavior and Linux weights must remain unchanged.
- No assertion, retry, timeout, or platform coverage relaxation.

## Review Focus

- A new spec missing from the macOS table receives the existing median fallback and is assigned exactly once.
- The macOS flag cannot silently use the Linux table; predicted hosted loads must match the checked-in measurements.
- Invalid macOS shard indices/counts fail through the same validation as general shards.
- Workflow required-job names and aggregate gating remain five-of-five.
- Documentation identifies the source hosted run and a repeatable refresh path.

---

### Task 1: Hosted macOS weight contract

**Files:**

- Create: `packages/desktop/scripts/desktop-shard-macos-weights.json`
- Modify: `packages/desktop/scripts/desktop-shard.cjs`
- Modify: `packages/desktop/scripts/desktop-shard.node-test.cjs`

**Interfaces:**

- Produces: `MACOS_RELEASE_WEIGHTS`, `--weighted-macos-shard=N/M`, and five hosted-weight assignments.
- Preserves: `weightedSpecs(index, files, costs, count)` and `--weighted-shard=N/M`.

- [ ] **Step 1: Write failing tests** that require an explicit macOS argument, exact inventory union/uniqueness, the measured five-bin costs, max/min balance below 1.18, fallback assignment for an unknown spec, and invalid-index rejection.
- [ ] **Step 2: Run `node --test packages/desktop/scripts/desktop-shard.node-test.cjs` and verify failures show the macOS interface/table is missing.**
- [ ] **Step 3: Add the hosted weight table from run `48356435366` and implement the explicit macOS argument with the existing greedy partitioner.**
- [ ] **Step 4: Rerun the Node contract and verify all cases pass without changing general shard predictions.**
- [ ] **Step 5: Commit with `perf: rebalance macos release shards`.**

### Task 2: Release workflow and operations contract

**Files:**

- Modify: `.github/workflows/test.yml`
- Modify: `packages/website/tests/releaseWorkflow.test.ts`
- Modify: `docs/ci-performance.md`
- Modify: `CHANGELOG.md`

**Interfaces:**

- Consumes: `--weighted-macos-shard=N/M` from Task 1.
- Produces: five release jobs using hosted macOS weights with unchanged worker count and gates.

- [ ] **Step 1: Write a failing workflow test requiring `--weighted-macos-shard`, rejecting the general flag, and retaining `--workers=2`.**
- [ ] **Step 2: Run `npm test --workspace=@carvd/website -- tests/releaseWorkflow.test.ts` and verify it fails against the general flag.**
- [ ] **Step 3: Switch the macOS workflow command and update the runbook/changelog with source and predicted loads.**
- [ ] **Step 4: Run workflow, shard, and CI contract tests.**
- [ ] **Step 5: Run all required desktop and website scoped checks.**
- [ ] **Step 6: Commit with `perf: use hosted macos shard weights`.**

### Task 3: Hosted qualification and merge

**Files:**

- Modify only if the hosted evidence reveals a reproducible defect.

**Interfaces:**

- Consumes: the completed workflow and branch.
- Produces: a successful non-publishing release-profile run and merged PR.

- [ ] **Step 1: Push the branch, open a PR targeting `develop`, and dispatch `test.yml` with `profile=release`.**
- [ ] **Step 2: Monitor PR checks and the exhaustive profile through completion; record every macOS job duration.**
- [ ] **Step 3: If the profile fails, use systematic debugging and test-first fixes; otherwise update the runbook with the measured result if materially different.**
- [ ] **Step 4: Run final verification and squash-merge after all required checks are green.**

## Self-Review

- Spec coverage: separate weights, explicit selection, exact coverage, unchanged topology, documentation, and hosted proof each have an owning task.
- Step scan: each production change is preceded by a failing contract and followed by scoped/full verification.
- Type consistency: Task 2 consumes the exact argument produced by Task 1.
- Review focus: unknown specs, table selection, invalid input, gates, and refresh provenance are all exercised or documented.
- Proportion: three tasks cover one partitioning change, its workflow adoption, and hosted acceptance without unrelated CI refactoring.
