---
name: hillclimb
description: Improve a measurable outcome on a reviewed local branch. Use when the user asks to hillclimb or optimize a metric against a benchmark.
---

# Hillclimb

Agree on what counts as an improvement before changing the code. Then try independent ideas in parallel and measure them one at a time. If a workflow called you, return the results to it.

## Agree on the experiment

Read the code and run the tests. Reproduce the reported problem with a representative workload. Check data size, history, cache state and concurrency. If the symptom doesn't appear, find out why before optimizing.

Reuse a benchmark or write a repeatable command. Check that it distinguishes realistic cases. Report errors and completed work alongside the metric. An importer that skips half the rows can look twice as fast. Repeat the baseline enough to estimate noise and record passing correctness checks.

Settle only open questions with the user, one at a time. Recommend a concrete setup covering the workload, metric, unit, direction, target, smallest meaningful improvement, correctness checks, secondary limits such as memory, comparison method and safe parallel builds or tests.

Agree when to stop. Use a confirmed target or a minimum number of distinct hypotheses before deciding whether more work is worthwhile. Don't invent a time, token or attempt limit.

Show the setup and wait for an explicit start. A calling workflow can provide both approvals. Keep a record outside workers' write access with the agreement, baseline and each attempt's hypothesis, base, candidate commit, result and evidence paths.

## Run a batch

1. Pick independent hypotheses from the code and the attempt log. Name the mechanism each one should improve. Start every candidate in a batch from the same accepted commit. Run independent attempts together when they can build without contention.
2. Give each worker its own worktree, attempt ID, scope and allowed checks, with separate build outputs, test data and ports. Workers never run the reserved benchmark.
3. Keep every candidate on a local attempt branch before you discard or integrate it, rejected and partial ones too. A SHA in a log doesn't keep a commit alive.
4. Wait for the whole batch, then make sure every worker's builds, tests and services have actually stopped. A completion message, an error or a timeout doesn't prove the machine is idle. Sort out unknown process state before you measure, and only stop processes you own.

## Measure and decide

Measure one candidate at a time on an idle machine, with the frozen method, data, build settings and cache treatment. Build each candidate before you time it, and recheck the baseline as agreed, so machine drift can't look like a win. Each candidate gets one outcome:

- **Accepted**: it beats noise, passes correctness, holds the constraints, and is worth the complexity it adds. A change that removes complexity and holds the metric within noise counts too.
- **Rejected**: a valid measurement or check disproves it, or it breaks a constraint.
- **Inconclusive**: instrumentation failed, noise won, or it didn't finish. Never use one as the next baseline.

Bring a real architectural tradeoff to the user with its evidence, and keep working on independent ideas while you wait. Integrate accepted candidates one logical change per commit, then measure the combination and run the correctness checks on it, because things that help separately can interfere. A broken benchmark means a new agreement and a new baseline, never a comparison across methods.

## Stop, review and return

When several attempts fail, revisit the measured path. Check whether a different approach or a combination of near misses could explain the result. Try remaining inexpensive ideas before declaring a plateau.

Stop at a confirmed target, or after the exploration minimum when what's left isn't worth it. If you missed the goal, say so. Compare the final branch with the original baseline, and run an independent cross-family review on both the final diff and the benchmark evidence.

Report the metric with units, the baseline and final values, each attempt's outcome, the correctness and review results, the evidence paths, and why you stopped. Keep the accepted branch, the attempt branches and the logs. Deliver a reviewed local branch unless the user authorized a push or a PR. Never merge.
