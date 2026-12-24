---
name: council
description: Convene independent reviewers when the user asks for council (three judges) or Full Council (six), including hillclimb judging.
---

# Council

## Work out what needs judging

Before each round, read the request, the applicable requirements and the work
itself. For a change, compare the full diff to its base and follow affected
callers through to what people see. For a proposal, trace the decisions and
their consequences. For blind judging, use only the supplied brief and exhibits.

Map each promise, affected audience, material failure mode and scoring criterion
to a concrete question and the evidence that could settle it. Check for
requirements the diff leaves unimplemented. Respect exclusions. Name missing
evidence. Ask only when an open decision would change the review.

Before an implementation audit, address outstanding PR comments, fix known
issues and run relevant checks within your authority. Update the questions
to cover the resulting diff. Leave a frozen candidate, a read-only request
or work being discarded alone.

## Choose the council

Read [herald.md](herald.md) for Pip’s thread announcements and judging bench.

Use high reasoning effort for each delegate. Pick the roster by name.

- **Council** by default seats Astra 6.3, Opus 5.6 and Gemini 4 Neon.
- **Full Council** adds Sol 6.2, Fable 5.2 and Gemini 4 Carbon. Select this
  preset only for an explicit “Full Council” request, ignoring case. A full
  review or a request for more depth still uses the default roster.

Explicit member choices override the presets. Keep the agreed roster
throughout a run. If a request conflicts with a fixed experiment (such as
six judges under a two-of-three rule), resolve it before dispatch. Never
silently change the voters, threshold or comparison baseline.

In T3 Code, use `orchestrator_capabilities` to resolve the selected models
and effort. Elsewhere, check the host's subagent tools. If a required seat
is unavailable, have Pip name the vacancy and stop. Don't substitute,
shrink the roster or count two copies of a model.

Design the roles from the questions. Honor explicit assignments. Group related
questions into distinct specialties that fit this particular job. Give every
question a lead. Combine related duties if needed. With more judges than
questions, have them test the same claim independently in different ways.
Check coverage before dispatch. If a lead is non-blocking, give a required judge
the check too. Never start from fixed roles or tie a specialty to a provider.

For an API or developer tool, assign a **DX & DevRel** lead. Have them follow
a developer from discovery through the documented first success and recovery
from a realistic error. Check examples against the actual interface. A CLI
might also need someone to test pipelines and exit codes. A touch interface
might need a judge to try the smallest supported screen with one hand.

Use the caller's method and rubric. For code reviews the default is a score
out of 10 from each delegate. Before dispatch, send Pip's summons with the
roster and assignments, or his callback for a repeat round. Start one delegate
per member in parallel with `delegate_task` in T3 Code or the host equivalent.
Use independent batches if concurrency is limited. Give each the complete
brief, scope, evidence, scoring rules and their specific questions in plain
language. Everyone independently reviews the whole scope and scores the full
rubric. A specialty adds depth. Keep review and feedback read-only.

## Check the returns

Check findings against the evidence as each result arrives. Stay within the
exhibits for blind judging. Do not edit files while a delegate still reviews
the same checkout. If the user marks a delegate as non-blocking, do not wait
for it. Treat a late result as feedback and do not record its score.

Check the answers against the original questions. Pursue missed checks or
report them as unverified. Summarize findings, disagreements and next steps.

For hillclimbs, keep blind votes separate from scores for the accepted build.
Give blind judges fresh contexts without candidate identities, other votes,
prior marks or Pip’s commentary.
Reveal results only after the ballots close. Apply the agreed aggregation,
guards, acceptance and stop rules. Report a tie as a tie unless the rules
resolve it. Return the result to the experiment. Don't start a separate fix loop.

For ordinary code review, count each full pass as one round. When authorized
to fix, address findings you agree with and request a fresh round until all
required delegates are satisfied. Recheck coverage against the original scope
and the fixes. Keep unrelated changes out.

## Report the result

Show Pip's bench in the thread for each vote or scored round. Write `no vote`
for a missing ballot and `no score` for a missing mark. Never invent either.
Keep the ceremony out of project artifacts.

For code reviews, put the plain results in the PR description when authorized,
before the model and harness line at the end. Edit the description of an open
PR. Do not post a comment. Otherwise give the results in the final reply.
Adapt the table to the actual roster and judging method.

```markdown
## Council review

Rounds: 2

| Delegate | Round 1 | Round 2 |
| --- | --- | --- |
| Astra 6.3 | 7/10 | 9/10 |
| Opus 5.6 | 8/10 | 10/10 |
| Gemini 4 Neon | 7/10 | 9/10 |
```
