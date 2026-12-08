# CI Under Ten Minutes Design

## Intent

Carvd Studio pull requests need useful, required feedback in no more than ten minutes. The current pipeline takes roughly 55 minutes because every PR runs the complete Electron Playwright suite on Linux, Windows, and macOS, and the same commit is often validated again on branch pushes, promotion, release, and automated housekeeping PRs. The Electron suite also launches a fresh desktop process for most of its 257 tests.

The design keeps exhaustive cross-platform qualification for releases while making ordinary PR validation fast enough to support an iterative development loop.

## Goals

- Enforce a hard ten-minute execution budget, measured from the first required job starting to `PR Gate` becoming ready.
- Report event-to-gate latency, including GitHub runner queue time, with a ten-minute P95 target; runner queue time is reported but cannot fail the build because it is outside repository control.
- Preserve lint, type, unit, API/PostgreSQL, website, packaging-smoke, and desktop E2E regression coverage appropriate to the changed files.
- Run exhaustive Electron E2E on Linux, macOS, and Windows exactly once for a release commit.
- Reduce full-suite runtime by reusing Electron processes wherever test isolation can be restored deterministically.
- Ensure every PR exposes one stable required check so conditional jobs, skipped jobs, rebases, and canceled obsolete runs cannot strand branch protection.
- Record per-job and end-to-end timing so regressions against the ten-minute budget are visible.

## Non-goals

- Making signing, notarization, and three-platform packaging finish within ten minutes.
- Removing full cross-platform release qualification.
- Hiding failures by making meaningful tests optional or ignoring flaky tests.
- Converting process-lifecycle, update, quit, restart, profile-migration, or native-file tests to shared Electron sessions.

## Anti-goals

- Do not rely on administrator branch-protection bypasses.
- Do not make macOS hosted-runner availability part of the required PR critical path.
- Do not run identical validation workflows for both a push and its associated PR.
- Do not share mutable application state without an explicit, tested reset contract.

## Constraints

- Required PR checks target `develop`; feature branches never push directly to `develop` or `main`.
- Release validation remains cross-platform and fail-closed.
- Node stays on the repository `.nvmrc` version and package installation stays lockfile-driven with `npm ci`.
- Existing Playwright retries and `failOnFlakyTests` behavior remain enforced in CI.
- Branch protection must require a stable aggregate check rather than a variable set of path-dependent jobs.

## Approaches Considered

### 1. Shard the full suite across all three operating systems on every PR

This preserves maximal PR coverage but multiplies runner cost and still cannot guarantee ten minutes because macOS runners may wait fifteen minutes without allocation. It does not address duplicate workflow triggers. Rejected for the PR critical path.

### 2. Run only a small hand-curated smoke suite on PRs

This is inexpensive and predictable but loses broad regression coverage for desktop-heavy changes. It remains useful on Windows and macOS during releases, but by itself is too weak as the sole desktop PR gate.

### 3. Change-aware fast gate plus sharded Linux E2E, with full release qualification

This is the selected approach. PRs run fast checks relevant to their changed paths. Desktop-impacting changes run the complete Linux Electron E2E suite split into six shards by default, while macOS and Windows full suites run only in release validation. Release workflows invoke the reusable full profile once and do not also trigger a second push-based Test workflow. A stable aggregate `PR Gate` is the only required branch-protection context.

The initial four-shard run put 73 tests on shard 3, including licensing, native file, recovery, and release-authoring cases. That shard reached the eight-minute timeout after case 59. Six shards are now the default. Callers can set `desktop_shards` explicitly. [PR #502 validation run](https://github.com/mdbaldwin1/carvd-studio/actions/runs/47992875548)

## Architecture

### Workflow profiles

`.github/workflows/test.yml` becomes a reusable workflow with explicit inputs: `profile` (`pr` or `release`) and `desktop_shards` (default `6`):

- `pr`: path-aware jobs, Linux-only sharded desktop E2E, and a stable aggregate gate.
- `release`: every fast job unconditionally plus exhaustive Linux, Windows, and macOS desktop E2E.

The workflow is triggered directly only for pull requests. Pushes to `develop` and `main` do not independently start the same test matrix. `.github/workflows/release.yml` invokes the reusable workflow with `profile: release` and then packages the already-qualified commit.

### Change classification

A small repository script classifies the pull request's merge-base-to-head changed paths into booleans for `desktop`, `api`, `website`, and `workflow/shared`. Desktop paths select desktop checks; website paths select website checks; API/licensing paths select API and desktop checks; root dependency files, shared packages, repository configuration, and workflow files select all surfaces. Documentation-only changes select only classification and the aggregate gate. An unavailable base or ambiguous path fails closed by selecting all surfaces. The script is unit tested with explicit path-list fixtures and is used by a lightweight `changes` job. Release profiles do not use path filtering.

Every conditional job reports success, failure, cancellation, or skip to the aggregate gate. `PR Gate` runs under `if: always()`. It succeeds only when every selected job succeeded and every unselected job was intentionally skipped. A selected job that failed, was canceled, or has no result fails the gate. `PR Gate` is the sole required branch-protection context for `develop` and hotfix pull requests to `main`.

### Desktop PR E2E

Desktop-impacting PRs run six self-contained Linux shard jobs by default. Each shard creates its own ephemeral license fixture, signing key, embedded public key/API URL, Electron build, and Playwright run. The default six-way partition uses `--weighted-shard=N/6` to build a Playwright test list from the discovered specs and their measured Linux durations. Other shard counts use Playwright’s native partitioner. See the [CI runbook](../../ci-performance.md) for timing provenance and refresh instructions. The Electron build is sub-second locally and is not the bottleneck; sharing a prebuilt artifact would incorrectly couple independent ephemeral fixture material. Test and blob-report directories are uniquely named per shard, and failure diagnostics are uploaded under `if: always()`.

Each selected desktop shard has an eight-minute job timeout so the aggregate gate has time to evaluate within the hard budget. The ten-minute execution budget is enforced by a final timing assertion in `PR Gate`. A budget miss fails with measured durations and the slowest jobs. Event-to-gate and queue-time metrics come from GitHub Actions job timestamps through the Actions API using read-only actions permission; inability to obtain timing data fails closed for the execution-budget assertion and is surfaced explicitly.

### Electron session reuse

A custom Playwright fixture provides a worker-scoped `RunningElectronApp` for reusable tests. A test-only main/preload IPC hook, unavailable in production builds, performs a deterministic reset before each test that:

- dismisses or rejects open dialogs and native-test overlays;
- resets project, selection, camera, interaction, UI, snapping, assembly-editing, license-test, and custom-cut editing stores;
- clears test-created project/library data and returns to a blank project;
- verifies no unexpected extra BrowserWindow remains;
- fails the test if reset cannot prove the clean baseline.

Specs whose purpose includes launch arguments, process exit, restart, crash recovery, updater behavior, profile persistence/migration, native open/save dialogs, or quit behavior continue using isolated `launchElectronApp`/`closeElectronApp` lifecycles.

Migration happens by explicit allowlist. A spec moves to the reusable fixture only after its state requirements are covered by reset-contract tests. The initial denylist includes harness lifecycle, window/app behavior, updater/restart, quit lifecycle, recovery/autosave, analytics lifecycle, license/trial lifecycle, project-file lifecycle, native import/export, and native close/file-transaction rounds. These remain isolated even if their filenames change, with the policy encoded and tested rather than inferred only from naming.

### Release qualification

Release validation retains the complete suite on all three operating systems and runs every fast suite unconditionally. It benefits from session reuse but is not constrained to ten minutes. The Release workflow is the sole post-`main` owner of exhaustive validation and calls the reusable workflow exactly once per workflow execution; a separate push-triggered Test workflow must not duplicate it. Manual dispatch defaults explicitly to the `release` profile so it cannot accidentally perform a partial qualification.

### Measurement

CI writes a machine-readable timing summary containing event time, first-required-job start, queue time, setup time, test time, job wall time, shard balance, Electron launch count, and aggregate required-gate readiness. The PR summary shows both the hard execution-budget result and the informational event-to-gate P95 metric. P95 is computed over the latest successful desktop-impacting PR runs on the same workflow revision, with sample size shown; insufficient history is reported rather than fabricated. The initial acceptance target is:

- non-desktop PR execution budget: at most 7 minutes;
- desktop-impacting PR execution budget: at most 10 minutes;
- event-to-gate latency: at most 10 minutes P95, reported but not failed on external queue delay;
- each of the six default Linux shards within 20% of the median shard duration;
- reusable E2E classes launch no more than once per Playwright worker attempt;
- release runs exactly one exhaustive cross-platform validation matrix per Release workflow execution.

## Workflow Contract

- Pull requests use the `pr` profile and default to six desktop shards. Releases call `test.yml` once with `profile: release`.
- `workflow_dispatch` exposes the same inputs and defaults to `profile: release`.
- Workflow concurrency is keyed by workflow and pull request (or ref when no PR) with `cancel-in-progress: true`, so obsolete commits do not consume runners or leave competing required contexts.
- PR classification uses the pull request base SHA/merge base and head SHA supplied by GitHub, never a shallow `HEAD^` guess.
- Each shard job emits distinct Playwright blob-report artifacts and failure artifacts. Reports may be merged for presentation, but each shard's raw artifact remains independently downloadable.
- The aggregate gate consumes explicit classifier outputs and explicit job results; no selected job may disappear behind a false job-level condition.

## Rollout

1. Add measurement and stable change classification without changing required coverage.
2. Remove duplicate push/PR/release triggers and introduce the stable aggregate gate.
3. Add self-contained Linux sharding and enforce the ten-minute PR budget.
4. Add the reusable Electron fixture and migrate safe spec families incrementally.
5. Tune shard balance from observed timings and document branch-protection changes.

Each stage is independently reviewable and must keep release qualification exhaustive.

## Failure Handling

- A shard failure uploads its Playwright report and blocks `PR Gate`.
- A fixture reset failure is a test failure, never an automatic process relaunch that hides contamination.
- A missing change-classification base fails safe by selecting all surfaces.
- A canceled or missing required conditional job fails `PR Gate` with its job name.
- macOS runner allocation failures can delay releases but cannot delay ordinary PR merges.
