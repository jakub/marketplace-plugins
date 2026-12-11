# Evidence for the model guide · 2026-12-11

[The charter](../../charter/charter.md#models) has the picks. These results explain why effort and the kind of work matter.

**Code** averages [AA's](https://artificialanalysis.ai/methodology/intelligence-benchmarking) Terminal-Bench 4.1 and FrontierCode-AA 2.0 scores. **$/task** is the geometric mean of their costs. **Native** uses [Cognition FrontierCode 2.0](https://cognition.com/frontiercode) with each model's own agent. Compare within a column. Comparable coding times were unavailable.

Model and effort   |  Code | $/task | Native | Native $
------------------ | ----: | -----: | -----: | -------:
Opus 5.5 med       | 43.05 |   2.63 |  31.43 |     1.70
Fable 5.2 low      | 46.49 |   3.03 |  35.26 |     2.62
Fable 5.2 high     | 54.61 |  11.39 |  46.24 |     8.40
Sol 6.2 med        | 47.47 |   0.56 |  38.29 |     0.69
Sol 6.2 high       | 49.15 |   0.71 |  39.72 |     0.88
Astra 6.3 low      | 35.87 |   0.48 |  18.29 |     0.74
Astra 6.3 med      | 52.69 |   1.22 |  35.30 |     1.34
Astra 6.3 high     | 54.55 |   2.47 |  39.48 |     2.22
Astra 6.3 xhigh    | 55.66 |   3.41 |  43.90 |     2.89
Gemini 4 Neon med  | 45.99 |   2.66 |  38.16 |     2.17
Gemini 4 Neon high | 53.46 |   4.92 |  46.24 |     4.38

- Astra medium does well on the fixed harnesses. Sol medium edges it on the native run. Astra low loses ground on both, so check the effort before assuming the larger model will do better.
- Fable high and Neon high tied on the native run. Both are credible choices for repo work. The user's experience favors Neon for docs and visual checks.
- The benchmarks don't measure review precision, conversational fit or subscription usage.
