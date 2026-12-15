---
name: rank-models
description: Refresh the charter's model guide from benchmarks and host capabilities. Use when the user asks to revisit the lineup or assess a new release.
---

# Rank models

Keep the charter short enough to choose a writer or reviewer without opening the benchmark data. Put the evidence for those choices in [the reference](reference.md).

## 1. Candidates

Check which models and efforts the host offers. In T3 Code use `orchestrator_capabilities`. Record disabled providers separately. Compare OpenAI, Anthropic and Google. Leave retired releases out of the picks even if they're still available. Keep Haiku, max, ultra and Fireworks out of the picks unless the user asks. Record conversational preferences separately when comparable results are missing.

Check Daybreak Blue separately with `delegate`. A new Sol can win the benchmarks before it offers Daybreak access. Keep the charter's eligibility rule independent of the benchmark winner and leave aliases out of the picks.

Read the active choices in the charter and the evidence in `reference.md`. Keep the user's preferences for orchestration, taste, plan availability and specialist work. Ask about changes only after showing the evidence. For design, check [Code Arena WebDev](https://arena.ai/leaderboard?category=webdev) and [Design Arena](https://intelligence.ai/leaderboard/code/webapps) at the exact model and effort. Leave a missing rank or personal rating blank.

## 2. Sources

Check the [Artificial Analysis methodology](https://artificialanalysis.ai/methodology/intelligence-benchmarking) for current tasks, harnesses and weights. Recompute the whole field on the same evaluation versions. Record the date. On 2026-12-11, Intelligence Index v5.0.2 uses these measures.

- **Code** averages [Terminal-Bench 4.1](https://artificialanalysis.ai/evaluations/terminalbench-4-1) (66 tasks, mini-swe-agent) and [FrontierCode-AA 2.0](https://artificialanalysis.ai/evaluations/frontiercode-2-0) (132 tasks, Stirrup), three attempts each. Flow gives them equal weight.
- **AutoB** measures tool use on [AutomationBench-AA](https://artificialanalysis.ai/evaluations/automationbench-aa) (657 tasks). **Halluc** is the [AA-Omniscience v1.1](https://artificialanalysis.ai/evaluations/omniscience) hallucination rate (3,000 questions, lower is better). **Brief** is [AA-Briefcase v1.1](https://artificialanalysis.ai/evaluations/aa-briefcase) Elo (91 tasks). None measures review precision.
- **Native agents** run on [Cognition FrontierCode 2.0](https://cognition.com/frontiercode). Compare `new_score` and `cost` under each model and effort's `main` entry. Check the displayed leaderboard against the parsed scores. These runs share tasks with FrontierCode-AA but use different agents. Show them separately.

## 3. Extract and verify

Write a temporary script outside the repository. On each AA release page decode the JSON strings in `self.__next_f.push([1,…])` and concatenate them. Read the matching `initialModels` records by release, model ID and effort. The bare URL can contain several efforts.

- Multiply `terminalBench41`, `frontierCode20`, `automationBenchPartialScore` and `omniscienceHallucinationRate` by 100. Read `briefcaseBreakdown.overall.elo` directly.
- For task cost, find `weightedCostPerTask` by slug under `intelligenceIndexCostPerTask.evaluations`. Divide `terminalbench-4-1` by 0.10 and `frontiercode-2-0` by 0.15. Confirm each weight before using it. Cross-check against `evalCost.total` divided by task count on each evaluation page for overlapping model IDs. AA already averages repetitions. Reject a mismatch.
- For time, average the two evaluations' `evalTimePerTask` in seconds and divide by 60. When using [Slopalytics](https://slopalytics.com/), first verify the snapshot date, release, evaluation versions and arithmetic mean cost to the cent. Use `code.tokens / speed / 60`. The mirror's score weights differ from Flow's. Never reuse stale timing or treat missing speed as zero.

Show the raw table and Pareto chart via `plans:show` before applying preferences. If timings are missing, label a separate **quality and cost only** comparison. A row with missing time stays outside the timed roster. Never substitute a vendor speed claim, an older effort or overall index time.

## 4. Compare the candidates

Compute `Code` as the arithmetic mean of the two AA scores and `$/task` as the geometric mean of their costs. Keep full precision until display.

Build a Pareto frontier within each lab for each harness. Keep a result unless another matches or beats it on every measured axis and beats it on at least one. Use quality, elapsed time and cost. With incomplete timings, show a separate quality and cost comparison. Don't infer a speed winner.

Choose the model most likely to get the job right. If you expect equally good results, prefer the faster one. Let cost break the remaining ties. Use the evidence closest to the job. If results disagree across harnesses, explain where each model did well. To judge review quality, check which findings survived a reproduction attempt. Neither harness measures that.

## 5. Update the guide

Keep the charter's `## Models` self-contained. Give each tier a reason to use it, model versions and starting efforts. Consider a stronger model at lower effort before dropping a class. Check the actual effort's results. Keep small models for tightly bounded work with an independent check.

Preserve the user's choices about who can lead, subagent-only models and specialist access. The lead may write the change. Independent review crosses families with the writer. Ask before changing agreed roles or exclusions.

Generate a short table in `reference.md` from the extracted data. Keep only comparisons that explain a decision, with the date, sources and missing measurements. Benchmark costs don't measure subscription limits. Keep the full dataset out of the plugin.

## 6. Verify and report

Check the guide against the measurements and host options. Search `plugins/flow` for stale IDs and examples. Run `node test/flow/smoke-charter.mjs` and, before pushing, `node scripts/smoke-all.mjs`. The expanded charter must fit in 9,500 characters. Report which choices changed, why and what remains unverified.
