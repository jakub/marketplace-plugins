# Build the judging panel

Start with what the user wants to improve. A score should explain why one
attempt serves that purpose better and what to try next.

## Set the rubric before seeing the contenders

1. Read the brief, intended audience, baseline, real tasks and constraints.
   Identify the decision the marks will support. A vote between two designs,
   a quality score for a build and a timed benchmark answer different questions.
2. For each goal, name a distinct criterion, the evidence judges will inspect
   and what weak, good and exceptional look like on this task. Make each point
   count once. Separate hard failures from qualities that can trade off.
3. Show the proposed rubric with its scale, weights, aggregation, minimum
   improvement, guards, tie and missing-data rules, and stopping condition as
   applicable. Use the experiment's agreement. Resolve open choices with the
   owner before starting a hillclimb. Never invent a target or round limit.
4. Keep the rubric, judges, fixtures and method fixed across comparable rounds.
   Reuse an agreed rubric as written. If the task changes enough to need new
   marks, agree on the revision and rescore the baseline before comparing.
   Keep new observations outside the historical score until then.

## Calibrate every 1–10 score

Put this scale in every judge's brief, including ordinary code reviews.
Use the caller's explicit scale if supplied. Fill gaps with compatible
examples without shifting agreed boundaries. Apply identical anchors across
the panel. Judge against the brief, even if every candidate belongs in the
same band.

| Mark | Meaning | Example for checkout error recovery |
| --- | --- | --- |
| 1–2 | Broken or harmful. The core task fails. | Retrying charges twice or the retry is blocked. |
| 3–4 | Serious friction. Success needs a workaround. | The shopper must restart and re-enter the order. |
| 5–6 | Competent. The common path works with some friction. | Retry works but the message gives little guidance. |
| 7–8 | Polished. Common failures are handled well. | Clear recovery steps preserve the order. Focus recovery distinguishes 8. |
| 9 | Exceptional for this audience. Hard cases work too. | After a lost reply, the shopper sees the verified order status and a safe next action. |
| 10 | Exemplary across the agreed scope. No material weakness remains. | All agreed recovery cases pass, including interrupted retries and assistive input, with no remaining confusion in the tested journeys. |

For each criterion, replace the example column with brief, observable anchors
for this task. Spell out what earns the extra point within each pair. For
example, a duplicate charge earns 1, a blocked retry with no lost data earns
2. A clear retry that loses focus earns 7, one that restores focus earns 8.
Use whole marks unless agreed otherwise. Aggregates can be fractional.
Cite the observation behind the mark and what would earn the next band.
Reserve 10 for demonstrated coverage. Missing evidence gets no mark.

Keep first marks independent. When judges land in different bands, check
whether they applied different definitions or saw different behavior. Resolve
factual mistakes with evidence and preserve genuine differences of judgment.
Don't negotiate the marks toward a consensus.

## Choose dimensions for a new rubric

Use these prompts when designing the rubric. For an existing agreement,
keep every agreed dimension and its anchors. Report any additional observations
as unscored notes. For vote-only tasks use these questions to inform the vote
without adding numeric marks.

For a web page, include distinct **UI**, **UX** and **accessibility (a11y)**
scores. Ground each in the page's purpose. On a checkout, UI could measure
how clearly the total and primary action stand out. UX could test whether a
failed payment preserves the basket. Accessibility could test keyboard order,
focus recovery, labels, error announcements, contrast and reflow.

For visual work, judge **taste**. Use the taste skill if available within
the brief. In all cases name the intended feel and the audience.
Choose relevant subcriteria and give each a mark with a concrete observation.
Consider typography, type hierarchy, pairing, measure, kerning and tracking,
rhythm and spacing, alignment, composition, information architecture, color,
imagery, interaction feedback, motion and restraint. Put them under the right
dimension or score taste separately. Avoid counting the same flaw twice.

A magazine cover might hinge on the kerning of the masthead and the tension
between type and image. A dense dashboard might hinge on scan order, grouping
and whether the eye finds an incident before a decorative chart. Ask each
judge which choice gives the work its character and which edit would improve it.

Adapt just as deliberately outside visual work. A developer tool might score
time to first useful output, discoverability and recovery from a bad flag.
For a throughput hillclimb, keep the measured rate and units. Check completed
work and errors. Don't replace measurements with an opinion poll.

## Collect evidence and report

Give every judge the same rubric and equivalent evidence. Inspect the actual
work at the agreed sizes and states. Point to the screen, interaction, command
or trace behind each mark. A screenshot can't establish keyboard behavior or
a screen reader announcement. Mark unsupported checks unverified and apply
the missing-data rule. Never turn missing evidence into a pass.

For blind comparisons, use fresh contexts and neutral labels. Keep the key,
authors, other votes, past scores and Pip's commentary out of the briefs.
After voting closes, decode each ballot with its own key. Keep preference
votes separate from scores on the accepted build.

Show Pip's paddles for each judge's overall mark or vote. Follow with a compact
breakdown of criterion scores by judge, the agreed result, movement against
the comparable baseline, guard failures and the strongest disagreement.
If the rubric has no overall score, show the individual marks without making
one up. Compute any totals from the raw marks before rounding. Report ties
and incomplete panels as such unless the agreement resolves them. Return
the evidence, decision and most promising next experiment to the caller.
