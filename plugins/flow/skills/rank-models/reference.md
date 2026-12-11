# Model rankings

## 2026-12-11 · quality and cost

The charter holds the active choices. Use these comparisons when the choice depends on the work. A small coding exercise and a change that must fit an unfamiliar repository can favor different models.

The [Slopalytics](https://slopalytics.com/) benchmark snapshot dated 2026-11-18 still uses Terminal-Bench 4.0 and lacks Astra 6.3. **Index min** estimates inference time across AA's whole Intelligence Index. Never use it as coding time or to compute a timed frontier.

- **Code** averages [Terminal-Bench 4.1](https://artificialanalysis.ai/evaluations/terminalbench-4-1) and [FrontierCode-AA 2.0](https://artificialanalysis.ai/evaluations/frontiercode-2-0). **$/task** is the geometric mean of their task costs. AA's [v5.0.2 weights](https://artificialanalysis.ai/methodology/intelligence-benchmarking) are 10% and 15%. The raw totals on 11 overlapping models matched both recovered costs per task.
- **Native** and **Native $** come from [Cognition FrontierCode 2.0](https://cognition.com/frontiercode). Read across a single pair of columns when comparing models. Costs reflect benchmark API usage. Account quotas are separate.
- **AutoB** is AutomationBench-AA %, **Halluc** is AA-Omniscience v1.1 hallucination % (lower is better), **Brief** is AA-Briefcase v1.1 Elo. A dash means no measurement. Rows are comparisons, including some models outside the starting picks.

Rung                   |  Code | $/task | Native | Native $ | AutoB | Halluc | Brief | Index min
---------------------- | ----: | -----: | -----: | -------: | ----: | -----: | ----: | --------:
Sonnet 5.5 high        | 34.73 |   1.29 |  22.95 |     1.07 |  59.4 |   63.6 |  1630 |       7.1
Opus 5.5 med           | 43.05 |   2.63 |  31.43 |     1.70 |  61.2 |   66.9 |  1612 |       6.7
Opus 5.5 xhigh         | 51.91 |   7.55 |  44.72 |     5.18 |  65.0 |   65.0 |  1753 |      15.5
Fable 5.2 low          | 46.49 |   3.03 |  35.26 |     2.62 |  68.0 |   56.4 |  1562 |       5.6
Fable 5.2 high         | 54.61 |  11.39 |  46.24 |     8.40 |  71.4 |   58.0 |  1672 |      15.3
Fable 5.2 xhigh        | 54.60 |  21.11 |  50.18 |    17.73 |  74.2 |   60.4 |  1733 |      24.8
Terra 6.1 med          | 33.18 |   0.27 |      — |        — |  57.8 |   39.6 |  1191 |       3.1
Terra 6.1 high         | 40.19 |   0.41 |      — |        — |  58.5 |   37.0 |  1264 |       4.7
Sol 6.2 med            | 47.47 |   0.56 |  38.29 |     0.69 |  70.3 |   61.1 |  1495 |       4.0
Sol 6.2 high           | 49.15 |   0.71 |  39.72 |     0.88 |  69.9 |   60.0 |  1537 |       6.3
Sol 6.2 xhigh          | 48.90 |   0.87 |  39.78 |     0.98 |  70.6 |   56.2 |  1572 |       7.3
Astra 6.2 med          | 52.83 |   1.83 |  42.20 |     2.47 |  72.8 |   54.1 |  1406 |       6.0
Astra 6.2 high         | 54.63 |   2.77 |  43.56 |     3.95 |  76.0 |   58.1 |  1566 |       8.3
Astra 6.2 xhigh        | 57.56 |   3.29 |  44.12 |     4.29 |  76.1 |   57.7 |  1591 |       9.9
Astra 6.3 low          | 35.87 |   0.48 |  18.29 |     0.74 |  64.8 |   51.2 |  1169 |       0.9
Astra 6.3 med          | 52.69 |   1.22 |  35.30 |     1.34 |  72.3 |   50.0 |  1489 |       2.3
Astra 6.3 high         | 54.55 |   2.47 |  39.48 |     2.22 |  74.1 |   53.0 |  1646 |       4.2
Astra 6.3 xhigh        | 55.66 |   3.41 |  43.90 |     2.89 |  74.7 |   58.2 |  1691 |       5.8
Astra 6.3 persistent   | 55.84 |  18.24 |      — |        — |  74.8 |   66.3 |  1737 |         —
Gemini 4 Neon med      | 45.99 |   2.66 |  38.16 |     2.17 |  77.8 |   16.2 |  1517 |       7.3
Gemini 4 Neon high     | 53.46 |   4.92 |  46.24 |     4.38 |  79.2 |   13.9 |  1632 |      13.5
Gemini 4 Neon xhigh    | 54.78 |   7.61 |  44.83 |     7.67 |  79.3 |   14.4 |  1695 |      22.7
Gemini 4 Carbon med    | 50.53 |   9.43 |  40.90 |     4.49 |  77.6 |    4.2 |  1602 |      23.4
Gemini 4 Carbon high   | 53.36 |  10.99 |  42.62 |     5.06 |  77.8 |   11.4 |  1611 |      26.5
Gemini 4 Hydrogen high | 46.19 |   2.69 |  38.23 |     2.40 |  74.4 |    8.7 |  1494 |       7.8

### What changes the choice

With time set aside, the cheapest option within four points of each lab's top score differs by harness. Across 44 non-max model and effort pairs in the three labs, the AA pair picks Astra 6.3 high, Opus 5.5 xhigh and Neon high. Cognition picks Astra 6.2 medium, Fable 5.2 high and Neon high on its measured subset. The four-point tolerance expresses a preference. It says nothing about statistical significance.

- [Astra 6.3](https://artificialanalysis.ai/models/gpt-6-3-astra) medium nearly ties [6.2](https://artificialanalysis.ai/models/gpt-6-2-astra) medium on Code and costs a third less. Its native score trails by 6.9 points. At xhigh the native scores nearly meet.
- [Neon](https://artificialanalysis.ai/models/gemini-4-neon) high matches [Fable](https://artificialanalysis.ai/models/claude-fable-5-2) high on the native run at about half its cost. Fable xhigh adds 3.94 points there and doubles Fable high's cost. On the AA pair the two Fable efforts tie to a tenth.
- [Sol](https://artificialanalysis.ai/models/gpt-6-2-sol) high and xhigh are close on both suites. Neither suite grades whether a reviewer correctly rejects an unreachable finding.
- [WebDev](https://arena.ai/leaderboard?category=webdev) placed Astra 6.3 **max** first at launch. [Design Arena's agentic website board](https://intelligence.ai/leaderboard/code/webapps) had no named 6.3 result in this snapshot. The user's experience establishes conversation preference. Leave visual taste unscored.

### Reading the results

A small task can still demand a strong model. For example, changing one line in a lease check can let an expired worker overwrite its replacement. Consider the cost of missing that case alongside latency, available capacity and ease of verification. A cheap result that needs a second implementation costs both attempts.

The user likes Astra 6.3, Neon, Opus and Fable for conversation. Earlier taste ratings were Fable 5.2 at 10, Neon at 10 for writing and docs, and Opus 5.5 at 9 overall. Those preferences don't assign a default writer. No personal score was supplied for Astra 6.3.
