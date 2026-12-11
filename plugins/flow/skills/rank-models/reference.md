# Model rankings

2026-11-20 AA: `Code` mean(TB 4.0, FC 2.0), `Min` tokens/speed, `$/task` geom. mean, `AutoB` AutomationBench %, `Halluc` Omniscience hallucination % (lower better), `Brief` Briefcase v1.1 Elo. GPT-6.2 absent from Cognition v1.1; Sol 6.1 ran ~2× slower in Codex.

Rung | Code | Min | $/task | AutoB | Halluc | Brief | Start here for
- | -: | -: | -: | -: | -: | -: | -
Sonnet 5.5 high | 35 | 6 | 1.26 | 59 | 64 | 1634 | subagent: tight-oracle parallel slices
Opus 5.5 med | 43 | 8 | 2.58 | 61 | 67 | 1617 | default write, design, UI, copy
Opus 5.5 xhigh | 52 | 20 | 7.40 | 65 | 65 | 1760 | hard debugging, correctness, deadlocks
Fable 5.2 low | 46 | 6 | 2.97 | 68 | 56 | 1563 | fast chain write step-up (non-default)
Fable 5.2 high | 54 | 19 | 11.16 | 71 | 58 | 1677 | mentor, taste-10 UI/copy, hardest writes
Terra 6.1 med | 33 | 4 | 0.26 | 58 | 40 | 1191 | subagent: free parallel checks, low noise
Sol 6.2 med | 49 | 4 | 0.55 | 70 | 61 | 1495 | parallel split-lane review, chain speed
Sol 6.2 xhigh | 49 | 6 | 0.85 | 71 | 56 | 1580 | default adversarial code review
Astra 6.2 med | 53 | 5 | 1.79 | 73 | 54 | 1408 | fast deep review in chains, UI option
Astra 6.2 xhigh | 57 | 9 | 3.22 | 76 | 58 | 1594 | hard review, formal invariants, mentor
Neon 4 med | 46 | 9 | 2.61 | 78 | 16 | 1518 | default writing/docs, wide scout, visual QA
Neon 4 high | 52 | 16 | 4.82 | 79 | 14 | 1632 | independent review, tie-break
Neon 4 xhigh | 54 | 23 | 7.46 | 79 | 14 | 1699 | high-risk 3rd-POV review, mentor

Taste scores are `Fable 5.2` (10), `Neon 4` (10 writing/docs, on trial elsewhere), and `Opus 5.5` (9 overall), with OpenAI trailing aside from occasional `Astra` UI.
