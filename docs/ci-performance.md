# CI performance and validation

The goal is a required PR check within **10 minutes of the first selected job starting**, without dropping test coverage or weakening release validation. The implementation lives in [Test](../.github/workflows/test.yml), [Release](../.github/workflows/release.yml), and the [CI scripts](../.github/scripts/). Follow [AGENTS.md](../AGENTS.md) for the branch and merge workflow.

## Validation profiles and path selection

**Rollout status (December 8, 2026).** `develop` uses the accelerated workflow and requires `PR Gate`. Until promotion, `main` uses the legacy push-triggered Test workflow and requires its seven legacy checks for hotfixes. Follow the [branch protection procedure](#branch-protection) during the next `develop` → `main` promotion.

In the accelerated workflow, `Test` runs automatically on pull requests targeting `develop` or `main`, not on branch pushes. Superseded runs for the same PR are cancelled. Once promoted to `main`, `Release` invokes `Test` with `profile: release` on pushes to `main` (or a release dispatch); the release's packaging and publication steps wait for validation and credential checks.

The PR classifier checks the merge-base-to-head diff, using NUL-delimited paths with rename detection disabled so both sides of a rename are considered. The first matching rule in [classify-changes.mjs](../.github/scripts/classify-changes.mjs) applies to each path; the selected surfaces are combined across all changed paths.

| Changed path                                                                                                     | Selected surfaces                              |
| ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `packages/api/**`                                                                                                | API and desktop (licensing depends on the API) |
| `packages/desktop/**` containing `license` or `licensing` (case-insensitive)                                     | API and desktop                                |
| Other `packages/desktop/**`                                                                                      | Desktop                                        |
| `packages/website/**`                                                                                            | Website                                        |
| Root Markdown or Markdown under `docs/**`                                                                        | None (classifier and gate still run)           |
| Anything else, including lockfiles, workflows, shared configuration, unknown paths, or an ambiguous/missing diff | All surfaces                                   |

The selected jobs are:

- **API:** lint, typecheck, build, full PostgreSQL-backed tests, integration tests, and HTTP E2E tests with committed migrations applied to a disposable database.
- **Desktop:** renderer/main unit and integration tests, lint/typecheck/format, Linux package smoke test, and the full Electron test inventory partitioned into **six Linux shards** by default.
- **Website:** unit tests, lint/typecheck/format, Chromium E2E, and mobile Chromium commerce/privacy boundary tests.

The classifier runs Node contract tests in every profile. `PR Gate` always runs after its dependencies, explicitly requiring success for selected jobs and `skipped` for unselected jobs. An absent/invalid classification, missing required job, cancellation, unexpected skip, failure, or missing timing evidence blocks the gate. The gate also validates each expected matrix job independently using the current run attempt's Actions job records.

The release profile selects **all** fast suites regardless of changes, including API, desktop unit/lint/typecheck/format/package smoke, and website unit/lint/typecheck/format/E2E/commerce/privacy. It skips the Linux PR shards, runs one complete Electron E2E suite on Ubuntu 24.04 (displayed as `ubuntu-latest`) and Windows, and partitions the complete Intel macOS inventory across five weighted whole-spec jobs. Each macOS job uses two Playwright workers so cases inside the largest spec can execute concurrently. A lightweight aggregate job retains the protected `E2E Tests (macos-latest)` context and succeeds only when all five macOS jobs succeed. Desktop Electron CI fails a test that passes only on retry. The release timing budget is informational, not a ten-minute cutoff.

The five-job topology matches the observed hosted Intel capacity. Release v1.3.5 scheduled twelve jobs but only about five ran concurrently, forcing queue waves; its slowest whole-spec shard then ran 49.3 minutes with one worker. Five two-worker jobs preserve the inventory while removing seven repeated setup jobs and the one-worker critical path. The corrected exhaustive profile passed in 50 minutes 44 seconds, down from about 75 minutes for validation, with macOS jobs completing in 27–50 minutes. A later runner-image rollout showed that disabling Homebrew auto-update was not sufficient: run `48432422949` selected newer formula metadata anyway, compiled unsupported Intel packages for 63 minutes on one runner, and cancelled another at 90 minutes before its tests began. The replacement downloads checksum-pinned Intel PostgreSQL server and client archives (about 72 MB combined), verifies the required `pgcrypto` extension, reuses the image's OpenSSL 3, and never invokes `brew install`. Expect roughly a 40–55 minute validation critical path, subject to hosted runner and application contention, and record completed release-profile runs alongside this baseline.

The successful hosted profile in Actions run `48356435366` is the original source for `desktop-shard-macos-test-weights.json`; refreshes use newer successful profiles as described below. A whole-spec experiment in run `48375019237` showed that similar summed durations can hide severe two-worker contention: it moved the critical path past an hour and timed out a heavy UI scenario. Equal-total case assignments in runs `48391567432` and `48409649560` exposed the remaining scheduler constraint: the serial release-authoring suite and the largest Part Cuts case each occupied one worker lane, then inherited more work and extended their jobs to 59.2 and 43.8 test minutes. Run `48461403775` confirmed that keeping release authoring on one lane still set a 54.5-minute critical path even after the other four shards converged between 32 and 46 minutes. Release authoring now uses two independent serial lanes. Run `48475479133` then exposed the same retry-amplification risk in four Part Cuts family tests: 20 complete lifecycle scenarios were bundled into 14–31 minute cases, and the two active worker sessions consumed the 90-minute job limit before Playwright could write a report. Those scenarios are now individual cases, giving all five two-worker jobs equal capacity and limiting a retry to one operation lifecycle. Run `48489462529` passed every check and brought four macOS jobs down to 26.9–40.8 minutes, but keeping both authoring lanes on one runner left a 58.3-minute outlier. Its complete successful reports now supply the measured weights, and the sharder preserves each authoring lane atomically while placing the two lanes on separate runners. The general `desktop-shard-weights.json` remains the source for whole-spec Linux PR shards.

[Exact-head release-profile run `48560223757`](https://github.com/mdbaldwin1/carvd-studio/actions/runs/48560223757) passed every check at commit `f1454f4`. Its five macOS jobs completed in 41m33s, 47m18s, 38m27s, 39m11s, and 33m59s; the first selected job start to the completed aggregate gate was 50m20s (50m25s from dispatch). This is the current qualified baseline, down from the former roughly 95-minute exhaustive validation path. The run also validates two contention hardenings without reducing assertions: project-save scenarios invoke the production native menu command instead of depending on synthetic macOS shortcut delivery, and real material drags use 12 interpolation points rather than 40 while still proving pointer-session ownership, Alt-suppressed preview, snap release, final placement, and feature integrity.

Intel macOS release shards set `CARVD_E2E_TIMEOUT_MULTIPLIER=4`. Playwright's test and expectation defaults, helper-level canvas readiness waits, lifecycle transitions, export/file polls, and explicitly long scenarios use the validated multiplier, capped at four, so slower hosted rendering does not turn completed work into artificial test timeouts. Hosted runs also stream Playwright's line reporter while retaining the HTML report, preserving the active-case evidence if a job-level timeout interrupts report generation. Canvas handle tests additionally require the requested resize or rotate interaction session to start before synthetic pointer movement continues, seeded projects drain the renderer's deferred history reset before shortcut assertions, and transient recovery toasts are asserted before slower persistence checks. This does not relax assertions, retry policy, inventory coverage, or the release gate.

### Validate release coverage without publishing

Select `Test` (not `Release`) in Actions, choose a ref containing the new workflow, and use `profile=release` (the manual default). Equivalent CLI command:

```bash
gh workflow run test.yml --ref develop -f profile=release
```

Use the candidate branch/ref instead of `develop` when qualifying a specific commit; confirm its head SHA in the resulting run. Check that Ubuntu and Windows each execute one complete suite, five `macOS E2E shard N of 5` jobs execute with two workers each, `E2E Tests (macos-latest)` aggregates them successfully, the Linux PR shard job is skipped, every fast suite passes, and `PR Gate` succeeds. `Test` has no publisher or tag-creation job; even the Linux package smoke test uses `--publish never`. Do not dispatch `release.yml`, push to `main`, or create a tag just to validate this profile.

## Clocks and measured rollout

The [budget checker](../.github/scripts/check-ci-budget.mjs) records:

- **Initial runner queue:** Actions run `created_at` to the earliest selected job `started_at` (including `Classify Changes`).
- **Execution (hard PR limit: 600 seconds):** that first selected start to the instant the gate asserts the budget. It includes orchestration, subsequent runner queues, checkout/install/build/test/upload/cleanup, and gate setup, not just test time or the sum of worker times.
- **Event to gate:** run `created_at` to the same assertion instant, including initial queue. Informational.

See the `CI timing` section of the Actions run summary for the exact assertion-time values, jobs sorted by duration, and timing JSON. The `PR Gate` job's completion timestamp is a slightly later, conservative measure of when the actual check became ready. Both report styles are useful; do not mix them when comparing runs.

The gate also reports the following observations in Markdown and JSON.

- Per-job setup and test seconds sum completed, named Actions steps in each category. Build, lint, upload, cleanup and orchestration can account for the remaining wall time. The desktop test step includes fixture provisioning, the Electron build and Playwright. Blank cells indicate unavailable or inapplicable measurements.
- Shard balance uses complete selected shard job wall times. The report shows the median, largest absolute percentage deviation, and each shard outside ±20% of the median.
- The launch helper counts successful Electron process launches (isolated and reusable), including retries. Each desktop job uploads its small launch log and reusable-worker records. The gate downloads only metrics for the current attempt, checks reusable launches against worker reports, and shows how many selected desktop jobs contributed. A partial total counts observed jobs only. A missing total is displayed as unavailable.
- Informational P95 uses elapsed time from Actions run creation to the completed `PR Gate`. The gate reads the most recent 30 successful pull-request runs of this workflow and takes the latest 20 with a successful desktop shard and the same executed `test.yml` Git blob. The timing step name records the blob from the checked-out merge revision. Older, unmarked runs and docs-only runs do not contribute. With 20 observations the nearest-rank P95 is the 19th shortest duration. Smaller samples show **insufficient history** with the count. An unavailable history API is explicitly reported. The 600-second hard check always uses required jobs from the current attempt.

Measured on December 8, 2026 (UTC), using Actions run creation, first selected job start, and completed gate timestamps:

| PR/run                                                                      | Shards | Event    | First start | Gate complete | Initial queue | Execution to completion | Event to completion |
| --------------------------------------------------------------------------- | -----: | -------- | ----------- | ------------- | ------------: | ----------------------: | ------------------: |
| [#500](https://github.com/mdbaldwin1/carvd-studio/actions/runs/47988086724) |      4 | 04:38:17 | 04:38:20    | 04:46:10      |            3s |                    470s |                473s |
| [#501](https://github.com/mdbaldwin1/carvd-studio/actions/runs/47991131747) |      4 | 05:02:36 | 05:02:40    | 05:10:31      |            4s |                    471s |                475s |
| [#502](https://github.com/mdbaldwin1/carvd-studio/actions/runs/47995615954) |      6 | 05:36:42 | 05:36:45    | 05:43:42      |            3s |                    417s |                420s |

All selected jobs succeeded in these runs. #501 was desktop-only: API and website jobs were skipped. #500 and #502 selected all surfaces. #501's exact execution to budget assertion was 466.966s; #502's was 413.633s. In #502, the six-shard local discovery counts were 44/44/44/43/43/43: all 261 cases assigned exactly once, without reducing coverage. The hosted shard job durations in shard order were 342/264/249/354/241/203s; the slowest was 354s, below the 480s timeout. The API job took 376s, longer than any desktop shard.

An [earlier four-shard run of #502](https://github.com/mdbaldwin1/carvd-studio/actions/runs/47992875548) assigned 73 cases to one shard; it was cancelled at the eight-minute job timeout and the gate failed. The switch to six shards resolved the timeout without relaxing the budget or omitting tests. The six-shard run still has duration variance despite balanced counts (median 256.5s; the slowest was about 38% above median). The default partition now groups whole specs using those six hosted blob reports. It assigns the most expensive spec first to the lightest shard, including new specs at the median measured spec cost until refreshed. The predicted test workloads are 176.9–178.6 seconds across six shards. Hosted job wall times also include setup and fixture overhead; qualify the ±20% target on a subsequent hosted run.

### Branch protection

The current `develop` rule requires only `PR Gate` from GitHub Actions (app ID `15368`). The current `main` rule requires `Unit & Integration Tests`, `E2E Tests (ubuntu-latest)`, `E2E Tests (macos-latest)`, `E2E Tests (windows-latest)`, `Lint & Type Check`, `Website Unit Tests`, and `Website E2E Tests` from that app. Both branches retain strict required checks, administrator enforcement and required conversation resolution.

1. Inspect both rules before promotion. In the promotion PR, verify a standalone successful `PR Gate` from the `Test` workflow on the current commit. Coordinate the switch with promotion so hotfixes from the legacy `main` retain satisfiable checks.
2. Once the promotion PR emits that context, the branch administrator can switch `main` to require only `PR Gate` from app `15368` for the cutover, retaining the other protection settings. Merge through the normal protected PR workflow. If the candidate does not emit the gate, retain the legacy rule and investigate the workflow.
3. After promotion, verify the protected rule and confirm the next PR based on the promoted `main` emits `PR Gate`. Use these read-only commands with the promotion or hotfix PR number.

```bash
for branch in develop main; do
  gh api "repos/{owner}/{repo}/branches/$branch/protection" \
    --jq '{strict:.required_status_checks.strict, checks:.required_status_checks.checks, admins:.enforce_admins.enabled, conversations:.required_conversation_resolution.enabled}'
done
gh pr checks <pr-number> --json name,workflow,state,link
```

## Reproduce a desktop shard locally

Use Node from `.nvmrc`, `npm ci`, and PostgreSQL client/server binaries (`initdb`, `pg_ctl`, `createdb`, `psql`) plus OpenSSL on `PATH`. Linux also needs Playwright's Chromium system dependencies and Xvfb. For example, to reproduce shard 2 on Linux from the repo root:

```bash
npm ci
npx --no-install playwright install-deps chromium
export PATH="$(pg_config --bindir):$PATH"
CI=true NODE_ENV=test PLAYWRIGHT_BLOB_OUTPUT_DIR=blob-report/shard-2 PLAYWRIGHT_BLOB_OUTPUT_NAME=report-2.zip \
  xvfb-run --auto-servernum npm run test:e2e:shard --workspace=@carvd/desktop -- \
  --weighted-shard=2/6 --output=test-results/shard-2
```

On macOS or Windows, use the same npm command and environment variables for the desired shell, omitting `xvfb-run`. To reproduce an Intel macOS release shard, also set `CARVD_E2E_TIMEOUT_MULTIPLIER=4`, use `--weighted-macos-shard=N/5 --workers=2`, and direct `--output` to a shard-specific directory. To run the full suite locally, run `npm run test:e2e --workspace=@carvd/desktop` (under Xvfb on headless Linux). The licensing runner [test-license-flow.cjs](../packages/desktop/scripts/test-license-flow.cjs) is required: every shard provisions a separate disposable PostgreSQL database, loopback HTTPS license service, CA/signing trust, and builds an E2E-specific Electron app before launching Playwright. Never reuse a built E2E app across shards, point the fixture at a live service, or invoke bare Playwright for actual E2E execution. PR shards use one Playwright worker; Intel macOS release jobs use two. Local discovery only (does not execute the application or require fixture trust) can be checked with:

```bash
cd packages/desktop
npx --no-install playwright test --list
node scripts/desktop-shard.cjs 2 > /tmp/carvd-shard-2.txt
npx --no-install playwright test --list --test-list=/tmp/carvd-shard-2.txt
node --test scripts/desktop-shard.node-test.cjs
```

The Node test compares both the six-shard PR and five-shard release list outputs against the unsharded Playwright inventory and rejects any missing or repeated case. Linux PR shards use checked-in per-spec weights and assign whole specs to the lightest predicted shard. macOS release shards use per-test weights, preserve explicitly serial units, enforce five equal-capacity assignments, and require all 20 complete Part Cuts lifecycle scenarios to remain independently schedulable. Release authoring contains two named serial groups; the sharder keeps each 13-case lane atomic and requires the lanes to land on two different runners. To refresh the general weights, download all six blob artifacts from the same successful Linux attempt into one directory. Run the following commands from `packages/desktop`, review the diff, and rerun discovery and a hosted desktop PR. The input should include all specs, platform skips and normal first-attempt durations. Refresh the separate macOS table only from one complete successful five-shard Intel release-profile run, then rerun the exact-union/load contract and another hosted release profile.

```bash
PLAYWRIGHT_JSON_OUTPUT_FILE=/tmp/carvd-hosted.json npx --no-install playwright merge-reports --reporter=json /path/to/all-blob-zips
node scripts/desktop-shard.cjs --weights /tmp/carvd-hosted.json > /tmp/carvd-new-weights.json
cp /tmp/carvd-new-weights.json scripts/desktop-shard-weights.json
node --test scripts/desktop-shard.node-test.cjs
```

For macOS reports, merge the five successful blob artifacts the same way and generate case weights with:

```bash
node scripts/desktop-shard.cjs --test-weights /tmp/carvd-hosted-macos.json > /tmp/carvd-new-macos-test-weights.json
cp /tmp/carvd-new-macos-test-weights.json scripts/desktop-shard-macos-test-weights.json
node --test scripts/desktop-shard.node-test.cjs
```

### Reports and diagnostics

The local output paths below are relative to `packages/desktop`. GitHub stores these artifacts for seven days. Download artifacts for the correct **run attempt**, not a mixture of reruns.

| Artifact in Actions                                                                                              | Source directory                                                | Contents                                                     |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------ |
| `desktop-blob-shard-N-attempt-A`                                                                                 | `blob-report/shard-N/`                                          | Raw Playwright blob report (missing blob fails the upload)   |
| `desktop-diagnostics-shard-N-attempt-A`                                                                          | `test-results/shard-N/`                                         | Failure output and launch records under `electron-launches/` |
| `desktop-metrics-shard-N-attempt-A` / `desktop-metrics-OS-attempt-A` / `desktop-metrics-macos-shard-N-attempt-A` | The matching shard or full-suite `electron-launches/` directory | Successful launches and per-reusable-worker counters         |
| `playwright-report-OS` / `playwright-report-macos-15-intel-shard-N` (release profile only)                       | `playwright-report/`                                            | Full-suite or shard-specific HTML report                     |

Uploads are attempted even when tests fail; a timed-out or cancelled job may not reach its upload steps. For a combined PR report, download/unzip all blob artifacts from a single attempt into a directory, then run Playwright's report merger from the desktop workspace:

```bash
npx --no-install playwright merge-reports --reporter=html /path/to/all-blob-zips
```

The website Chromium E2E job also uploads `website-playwright-report` from `packages/website/playwright-report/` on failure.

## Electron isolation policy

The [spec-family inventory and static policy](../packages/desktop/tests/e2e/helpers/electron-isolation-policy.ts) classify every Electron spec. New specs (and renamed specs) require an explicit family decision; mixed specs inherit their strongest isolation requirement. Only renderer-only specs and the dedicated reset-contract suite may use [the reusable fixture](../packages/desktop/tests/e2e/helpers/reusable-electron-app.ts). Renderer-only classification does not force reuse. The test runner executes the policy tests before launching Playwright.

**Keep fresh, isolated Electron sessions** for analytics lifecycle, license/trial lifecycle, profile persistence, startup/window/native-window behavior, native close and quit, process/harness lifecycle, native import/export and file transactions, project-file lifecycle, recovery/autosave, and updater/restart tests. The policy also prohibits renderer specs from invoking protected preload operations, manipulating process handles or profile paths, or customizing Electron launch options.

The reusable worker launches one Electron process and resets before each test: dispose the old renderer, restore the authenticated disposable test profile, prove there is only one window and no queued dialogs/files, load a blank project, verify renderer/store/UI defaults, then clear captured console messages. A failed reset fails the test; do not fall back to running on dirty state. Worker teardown records launch counts and closes Electron. The reset bridge must remain available only to the authenticated test build/profile; do not expand production preload capabilities or reuse initialization across trust boundaries to gain time.

## Investigating budget regressions

1. For a missing classifier, selected job or matrix member after a partial rerun, open the Actions run and choose **Re-run all jobs** (CLI: `gh run rerun <run-id>`). Re-running only failed jobs leaves successful jobs in the previous attempt. The gate needs one complete attempt for its hard clock. Start with the current attempt's gate summary and timing JSON. Distinguish initial runner queue from execution, and check job conclusions and per-job start/end times. A long pause after the classifier is part of the hard limit.
2. Identify the critical path and inspect step logs for dependency installation/cache misses, fixture provisioning/build, test runtime/retries, and artifact upload/cleanup. If API, website, or packaging is now the slowest job, inspect that job rather than adding Electron runners blindly.
3. For shards, compare discovered test counts, durations against the median, raw blob timings, and diagnostics. Verify reusable worker metrics still report one launch per worker and ensure isolation/reset tests pass. If a shard hits eight minutes or differs by more than 20% from the median, investigate and tune shard count or workload balance as needed and rerun on a real PR; equal case counts do not guarantee equal run times.
4. Test alternative counts with `gh workflow run test.yml --ref <branch> -f profile=pr -f desktop_shards=<count>` (manual PR profile selects all surfaces if there is no PR merge base). Verify the union of shard lists is the full inventory exactly once, all expected jobs pass, and the ten-minute gate still passes. Update workflow input defaults, the gate script's default, and their contract tests together if the chosen default changes.
5. Recheck the unsharded release profile and branch-protection context after changing CI contracts. Preserve coverage, the eight-minute shard timeout, the hard ten-minute PR budget, and the denylisted isolation classes. Never hide a regression by skipping tests, loosening coverage/flaky-test rules, or bypassing the gate.
