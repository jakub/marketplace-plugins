---
name: council
description: Use when the user asks for council (three members) or Full Council (six) to review, judge a hillclimb, debate designs, prototype or collaborate on another task.
---

# Council

## Decide what the council owes the user

Infer the job from the requested outcome. Pick the roster separately. The
user can combine stages, like proposing architectures, building two of them
and having a fresh panel compare the results.

- **Review** existing work for specific defects, omissions and improvements.
- **Judge** a hillclimb, score an artifact or vote between candidates. Read
  [judging.md](judging.md) to build the rubric for this experiment.
- **Design** competing approaches, cross-critique them and recommend one.
- **Prototype** independent, runnable alternatives in one round by default.
  If the user wants authors to try each other's originals and build separate
  second editions, hand the whole experiment to [prototype](../prototype/SKILL.md)
  before dispatch. It can also pick up existing blind builds.

For another job, decide what each member must return, how much independence
the task needs and how to combine the answers. For example, investigators
can test competing explanations and bring back the observation that separates
them. Use plain language. No mode keyword is required. Stay read-only unless
the request authorizes changes. Use scores only where they help the decision.
For **every 1–10 score**, including code review, read [judging.md](judging.md)
and send every judge the same bands and task-specific examples before scoring.

## Work out the scope

First read the request and applicable requirements. Set any judging criteria
before inspecting contenders. Then examine the work itself. For a change,
compare the full diff to its base and follow affected callers through to
what people see. For a proposal, trace the decisions and their consequences.
For blind judging, use only the supplied brief and exhibits.

Map each promise, affected audience, material failure mode and scoring criterion
to a concrete question and the evidence that could settle it. Check for
requirements the diff leaves unimplemented. Respect exclusions. Name missing
evidence. Ask only when an open decision would change the review.

For a review of an implementation, address outstanding PR comments, fix known
issues and run relevant checks within your authority. Update the questions
to cover the resulting diff. Leave a frozen candidate, a read-only request
or work being discarded alone.

## Choose the council

Read [herald.md](herald.md) for Pip’s thread announcements and judging bench.

Use high reasoning effort for each delegate.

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
is unavailable before dispatch, have Pip name the vacancy and stop. Don't
substitute, shrink the roster or count two copies of a model. If a member
drops out after dispatch, keep independent work going. Report the missing
contribution and leave any decision that depends on it open.

Design the roles from the questions. Honor explicit assignments. Group related
questions into distinct specialties that fit this particular job. Give every
question a lead. Combine related duties if needed. With more members than
questions, test the same claim independently in different ways. For competing
solutions, give everyone the whole problem. Keep specialties as extra checks
on each complete answer so they don't dictate the designs.
Check coverage before dispatch. If a lead is non-blocking, give a required
member the check too. Never start from fixed roles or tie a specialty to a provider.

For an API or developer tool, assign a **DX & DevRel** lead. Have them follow
a developer from discovery through the documented first success and recovery
from a realistic error. Check examples against the actual interface. A CLI
might also need someone to test pipelines and exit codes. A touch interface
might need a judge to try the smallest supported screen with one hand.

### Optional duties for keeping scope honest

Assign either, both or neither to existing members as the work warrants.
Honor explicit requests. Keep the domain specialists and the agreed rubric.

- **YAGNI cynic.** When a proposal adds speculative features, abstractions
  or unrelated cleanup, ask what breaks if each addition goes away. If a
  simpler approach works, name the cut and show which requirements it still
  meets. Check why safeguards exist before proposing their removal. Line
  count alone proves nothing.
- **Pedant.** When requirements interact or repeated rounds risk drift, trace
  each agreed outcome and constraint to evidence at each stage. Mark it met,
  unmet or unverified. Flag work outside the brief and goals quietly dropped or
  redefined. Use the original request plus approved changes as the standard.

Recheck proposed cuts and fixes against that standard before accepting them.
For a resumable CSV export, the cynic might drop a registry for hypothetical
formats. The pedant still wants proof that resuming never duplicates a row.

## Dispatch

Before dispatch, send Pip's summons with the roster and assignments, or his
callback for a repeat round. Start the active members of each stage in parallel
with `delegate_task` in T3 Code or the host equivalent. Use independent
batches if concurrency is limited. Give each the complete brief, scope,
evidence, their specific questions, allowed actions and expected deliverable.
Include the relevant instructions below in the first prompt.

### Review or judge

Keep delegates read-only. Each independently reviews the whole scope and
scores the full rubric when scoring. For code review, ask for a score out of
10 by default. Follow the caller's method when supplied.

When called to judge a hillclimb round, return the result to the experiment.
Never start another optimization or review loop from a judging request.

When asked to run the hillclimb, use the project's hillclimb workflow and
bring the council in for the agreed judgments. Without a project workflow,
agree on the workload, method and stopping rule, establish a baseline, then
test isolated attempts under the same conditions. Accept only verified
improvements that pass the agreed checks.

### Design and cross-critique

1. Have each member independently propose the architecture they'd ship.
   Share the same constraints and comparison criteria. Withhold rival ideas
   and your preferred answer. Require a concrete data flow, key assumptions,
   operating costs, failure recovery and the hardest decision to undo.
2. Collect the proposals before sharing them. Send each author the other
   proposals. Have them identify each rival's strongest advantage, a concrete
   case where it breaks or wins, and what they'd change in their own plan.
   Let authors respond to material objections. Preserve real disagreement.
3. Check the decisive claims against the evidence. Compare the revised
   options on the same criteria. Pick one, explain the tradeoff and say
   what evidence would change the recommendation. Keep this advisory unless
   the user also requested implementation.

### Build independent prototypes

Honor the requested number of builds. By default each member builds one.
For fewer builds than members, assign the remaining members to independent
evaluation after the builds are ready. For three builds with Full Council,
choose one builder per provider by fit and use the other three as evaluators.
For more builds than members, run additional isolated batches. Give builders
the same starting revision, use case, fixtures, constraints and acceptance
checks. Keep rival work private until handoff.

For unattended work, settle consequential choices up front. Choose reversible
details yourself and record assumptions. Compare prototypes directly unless
asked to score them. For scoring, use the supplied rubric or derive a
provisional one from the brief before builds start. An exploratory comparison
doesn't change an existing hillclimb agreement.

Use a separate worktree and branch per builder (`isolation: "worktree"` in
T3 Code), or a separate directory per standalone prototype. Isolate build
outputs, test data, ports and services. Each builder owns a complete runnable
path. Ask for a distinct approach, run instructions, a working example, a
failure check and known limits.

Verify each result against the same task. Preserve all variants separately.
Return a comparison with a working path or verified private preview for each
completed variant, checks and any partial results. If a judging round follows,
use fresh independent judges. Don't merge, publish or deploy by default.

## Check the returns

Check findings against the evidence as each result arrives. Stay within the
exhibits for blind judging. Do not edit files while a delegate still reviews
the same checkout. If the user marks a delegate as non-blocking, do not wait
for it. Treat a late result as feedback and do not record its score.

Check the answers against the original questions. Pursue missed checks or
report them as unverified. Summarize findings, disagreements and next steps.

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
