---
name: rank-models
description: Refresh the model rankings and the charter's short list of starting picks from benchmark data, with one fixed procedure. Use when a new model ships, when the user asks to re-rank or retarget models, or when the as-of date is more than a quarter old.
---

# Rank models

The orchestrator needs a starting pick for each job. Keep the measurements here in `reference.md` so every seat doesn't have to interpret the benchmarks.

Choose the lead model for how the user wants to collaborate. Choose a writer for the task, then pick a reviewer from a family that didn't write the change. A benchmark can inform those choices. It can't measure how the user likes to work with a model or how much subscription quota they have left.

## 1. Candidates

Check which models and efforts the host offers. In T3 Code use `orchestrator_capabilities`. Record disabled providers separately. Compare OpenAI, Anthropic and Google. Keep Haiku, max, ultra and Fireworks out of the picks unless the user asks. A release with no comparable result can still be a conversation preference.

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

## 4. Build the per-lab Pareto roster

1. `Code` is the arithmetic mean of TB4 and FC2. `$/task` is the geometric mean of TB4 and FC2 task cost. `Min` is the comparable estimate from step 3. Keep full precision until display.
2. **Two tie bands**, both policy tolerances: scores within 4 points tie, and times within 1.5× tie.
3. Run Pareto elimination **inside each lab** so one lab never crowds out cross-lab diversity: a rung leaves if another rung in its lab scores at least as high and is either more than 1.5× faster, or within 1.5× and no more expensive.
4. Group top-down within each lab (4-point band; among rungs within 1.5× of the group's fastest time, the cheapest wins). Also check the **time-first frontier** (fastest wins in the tie band) to identify chain-throughput picks such as `Fable 5.2 low`, `Sol 6.2 med` and `Astra 6.2 med`.
5. With incomplete timing, show the strict quality and cost frontier separately for each harness. Remove a point only when another is at least as good on both measures and strictly better on one. For a provisional comparison within each lab, show the cheapest option within four points of its best score. Keep the timed picks separate.
6. Keep the rows that explain real choices. A new release may help with writing or collaboration even when another effort has a slightly higher coding score.

## 5. Apply the user's preferences

Let the lead choose the writer. Keep strong models in consideration for small assignments. The user has enough capacity at current usage and values a better result over a small saving. Reserve no work for a particular smaller model. A measured speed advantage on a chain, many independent jobs or actual quota pressure can justify one.

Keep conversation preferences separate from eligibility for subagent work. Preserve cross-family review against the writer. Check the charter for specialist and mentor instructions. Ask before changing agreed roles, exclusions, effort recommendations or personal taste ratings. Never infer a subscription limit from benchmark dollars.

## 6. Update the recommendations

Generate the table with a script from the extracted numbers, never by hand, so rounding agrees. Update `reference.md` beside this skill.

- **The table**: columns `Rung | Code | Min | $/task | AutoB | Halluc | Brief`, padded so raw markdown aligns, no outer pipes, text left-aligned, numbers right-aligned (`---: |`), and no trailing spaces. Order Anthropic, then OpenAI, then Google. Keep enough precision to show close scores. For a provisional comparison, show the native score and cost separately and identify missing timings.
- **Above the table**: as-of date, the four AA axes and cost/time basis, and Cognition cross-check caveats.
- **Below the table**, keep user preferences, override reasons and caveats.

Update only the starting picks in `## Models` in `plugins/flow/charter/charter.md`. Leave the table here. A ranking tells the orchestrator whom to pick when it needs another perspective. It doesn't mandate a review panel.

Check every claim against the new numbers, and search `plugins/flow` for any stale model IDs or examples.

## 7. Verify and report

Run `node test/flow/smoke-charter.mjs` (and `node scripts/smoke-all.mjs` before pushing). `smoke-charter.mjs` fails over 9,500 characters. A rankings change needs no version bump. Report the old and new tables, each row change and override, cross-check caveats, and any unverified source.
