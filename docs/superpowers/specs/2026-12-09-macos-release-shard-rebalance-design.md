# macOS Release Shard Rebalance Design

## Intent

Reduce the exhaustive macOS release critical path after the five-job/two-worker topology lowered validation from about 75 minutes to 50 minutes 44 seconds. The successful hosted run showed that Linux-derived spec weights leave macOS shard 1 at 49 minutes 34 seconds while shard 2 finishes in 27 minutes 18 seconds.

## Goals

- Assign all 262 Electron cases exactly once across five Intel macOS jobs.
- Balance assignments using the successful hosted Intel/two-worker measurements from Actions run `48356435366`.
- Keep five jobs, two workers, retry policy, assertions, platform coverage, and aggregate gating unchanged.
- Make the separate macOS weight source explicit and regression-tested.

## Non-goals

- Changing PR shards, Ubuntu/Windows release execution, or the reusable Electron fixture.
- Increasing worker count or relaxing timeouts/assertions.
- Guaranteeing a fixed hosted duration; runner performance remains variable.

## Approaches

1. **Use hosted macOS per-spec weights (selected).** Check in a separate weight table captured from the successful five-shard run and add an explicit macOS weighted-shard argument. This directly addresses the measured imbalance without changing capacity or concurrency.
2. **Add more macOS jobs.** Smaller assignments would reintroduce queue waves because hosted Intel capacity is limited, repeating the problem the previous change removed.
3. **Increase workers per job.** Three or four Electron workers would compete on a four-core runner and increase timeout/resource risk; the two-worker topology is already proven.

## Design

`desktop-shard.cjs` will load both the existing general weights and a new `desktop-shard-macos-weights.json`. `--weighted-shard=N/M` continues to serve PR/Linux behavior. `--weighted-macos-shard=N/M` uses hosted Intel weights. The release workflow changes only the macOS argument.

The inventory contract will prove that all five macOS assignments form an exact, duplicate-free union of the unsharded suite. It will also assert the hosted predicted loads and cap the max/min ratio, catching accidental fallback to the Linux weights. Workflow tests will require the explicit macOS flag. The CI runbook and changelog will record the source run and refresh procedure.

## Expected Effect

The prior hosted assignments carried approximately 90.9, 43.5, 60.5, 79.8, and 52.4 minutes of summed test duration. The selected greedy rebalance produces approximately 74.3, 63.3, 63.4, 63.0, and 63.1 minutes. Because two workers execute each job, this should move the critical path toward roughly 38–42 minutes including setup, subject to hosted variability.
