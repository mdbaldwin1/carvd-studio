# Faster Exhaustive Release Validation Design

## Intent

Reduce desktop release latency without weakening the exhaustive cross-platform gate. The v1.3.5 release took 95 minutes: macOS validation alone occupied 75 minutes, while packaging took about 19 minutes.

## Measured constraints

- GitHub supplied about five `macos-15-intel` runners concurrently; twelve jobs therefore ran in waves.
- Every macOS job repeated checkout, `npm ci`, trust checks, and Homebrew fixture setup.
- Whole-spec weighted sharding left `part-cuts-lifecycle.spec.ts` alone on shard 1, where its 15 cases took 49.3 minutes with one worker.
- The same suite is already designed for parallel workers (`fullyParallel: true`) and runs locally with four workers.
- Intel runners remain required because the earlier ARM runner pool was not reliably available.

## Approaches

1. Keep twelve one-worker shards. This preserves the current design but cannot remove runner queue waves or the 49-minute single-spec critical path.
2. Return to ARM runners. This could be faster but reintroduces the capacity failures that previously prevented releases from starting.
3. Match observed capacity with five Intel jobs and run two Playwright workers per job. This preserves the complete test inventory, removes seven repeated setup jobs, and lets cases within the largest spec execute concurrently.

Approach 3 is selected because it attacks both measured causes while retaining the same OS and every test.

## Design

- Generate five weighted macOS shards in the reusable release workflow.
- Pass `--workers=2` only to hosted macOS release shards. PR validation and Linux/Windows release behavior remain unchanged.
- Keep `failOnFlakyTests`, retries, the 4x Intel timeout multiplier, diagnostics, and the aggregate macOS gate unchanged.
- Make the shard-count contract a shared exported constant so discovery tests and required-job assertions cannot drift from the workflow.
- Update CI documentation with the v1.3.5 baseline, the capacity model, and the expected new critical path.

## Goals

- Preserve exhaustive Intel macOS validation exactly once per test.
- Eliminate queued waves beyond the available five-runner pool.
- Break the 49-minute single-worker critical path through two-worker execution.
- Keep PR validation under ten minutes.

## Non-goals

- Moving release validation to ARM.
- Removing OS coverage or skipping slow tests.
- Optimizing notarization or changing release artifacts.
- Refactoring individual E2E specs.

## Failure containment

- A contract test must prove five shards cover the entire discovered inventory exactly once.
- Workflow tests must require the five-entry matrix and two-worker command.
- The heaviest five-shard assignment must run locally with two workers before merge.
