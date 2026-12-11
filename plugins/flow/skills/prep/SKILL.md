---
name: prep
description: Turn an issue or a free-text idea into a ready-for-agent issue. Nothing enters the tracker any other way. Use only when the user asks to prep or grill a specific issue or idea. Never start it on your own from other work, a defect you found, or a "what next" survey.
allowed-tools: Bash(gh:*), Bash(git:*), Bash(ls:*), Bash(rg:*), Bash(node:*), Read, Edit, Write, Skill, AskUserQuestion, Agent, SendMessage, TaskOutput, mcp__t3-code__orchestrator_capabilities, mcp__t3-code__delegate_task, mcp__t3-code__task_status, mcp__t3-code__task_cancel, mcp__t3-code__t3_thread_read
---

# prep

Prep is the front door to the pipeline. You take an issue number or a free-text idea and turn it into a spec that a cold implementer can run hands-off, with no prior context and nobody to ask.

Prep writes no code and creates no worktree, except for the quick-fix shortcut in step 3. Keep the issue body updated in place as the spec, and record findings and decisions in journal comments so the user can trace them later. At a design fork, pick an option and explain why. Never spin off a second issue for a loose end. Turn established requirements into acceptance criteria, real choices into grill questions, and everything else into a "considered, not adopted" journal note with its reason.

## 1. Entry

If the request names a single issue (`42`, `#42`, or "issue 42"), run in issue mode. Otherwise, run in free-text mode. If a message mentions `#N` in passing while asking about something else, clarify which one the user means.

**Issue mode.** Fetch the issue with `gh issue view <N> --json number,title,body,labels,state,url,comments`. Stop if it's closed, `wontfix`, or `deferred`. If it already carries `ready-for-agent`, ask whether the user wants to prep it again.

**Free text.** Check open and closed duplicates first:

```bash
gh issue list --search "<terms>" --state all --limit 100
gh pr list --search "<terms>" --state all --limit 100
```

If an open match exists, recommend adopting it and switch to it only if the user agrees. If a closed, `wontfix`, or `deferred` match exists, show it and stop. Don't create a new issue until step 7.

## 2. Scout

Find the behavior the user wants to change. Check callers, tests, prior decisions and similar work. Tell the user what you found and what remains open. For a small change, do this yourself. Bring in readers for independent questions they can answer better or in parallel.

If the target looks arbitrary, read [question the ceiling](../../principles/question-the-ceiling.md). Look for a baseline in a trace, a benchmark or a real example. If the user keeps doing this by hand, consider what would let them skip the work next time.

Compare `tree-snapshot.mjs` before and after scouting, before you make any edits. If the tree moved, stop and identify the changes. Note untracked nested repos in the journal. Keep scouts and design seats read-only, check their snapshots per `delegate` §3 and give them the primary material. A proposal is evidence to weigh, never permission to change the repo.

- **In T3 Code**, use `delegate` for cross-family work, including the Codex trust check before any Codex child.
- **Outside T3 Code**, only native same-family seats are available. If the task requires another family, stop and tell the user to run it in T3.

## 3. Is it trivial?

If the task is small and already clear (obvious criteria, no open questions, no design forks), offer a shortcut once: do it now, go straight to `issue`, split it, or continue prep.

- Issue mode can skip straight to `issue` only if the issue already carries `ready-for-agent` and still satisfies the label contract.
- Free-text work can be done right away without a ticket, committed to `main` under the normal single-commit rules, without touching the tracker.

Wait for the user's explicit yes before taking a shortcut. Never jump into implementation just because the change looks small.

If the work is too large for one PR, recommend end-to-end slices (thin vertical paths through the system, not horizontal layers). Also suggest splitting when parts share no implementation changes and each can be tested and landed safely on its own, especially if one slice carries a lower risk tier. Each slice gets its own risk tier in step 6.

- **Early split (found here).** Run a separate prep for each slice, and don't create any issues yet.
- **Late split (found after design).** Finish both slices inside this prep so they share the design work. Give each slice its own grill, acceptance criteria, and `## Risk` section. Get the user's approval first and let them choose which slice keeps the original issue. Because a split slice is planned work rather than a loose end, step 7 creates its issue.

## 4. Settle the design

If the approach is clear, verify the premises and move on. When two approaches have different consequences, compare them against the same intended case. For a costly or hard-to-reverse choice, consider an independent proposal from another family. Give independent reviewers the same evidence without revealing each other's answers. Ask what requirement each objection protects and what would break. Recommend a choice and explain the tradeoff.

Check every design-critical premise against pinned source or a read-only command. Record the revision, input and result. If you need code to find out, agree on a first checkpoint, a pass condition and what to do if it fails. Block prep if that result would choose the design and the user hasn't agreed what happens next.

Make minor design calls yourself and journal them. Escalate every trust-model fork to the user: who can reach what, what an unattended tool can read or publish, and the security posture. Any exclusion that would allow rejecting a protected-topic finding (listed in `babysit` §Triage) is also a trust-model fork. Quote the user's answer verbatim in the journal and link that comment from `## Risk`. When the user replies, re-read the issue body (in issue mode) and `HEAD` before acting, because the answer is stale if either moved.

## 5. Grill

Use `writing:technical-writing` if available when drafting decisions and the issue body. Otherwise write them directly. Finish editing before hand-off because the claim pins the exact acceptance criteria.

If real choices remain, run the grill plugin's `grill-with-docs` skill with the alternatives and open questions (via `Skill` in Claude Code, or `$grill:grill-with-docs` in Codex, one question per turn). If it isn't installed, tell the user and grill inline: ask one question at a time, recommend the option that favors correctness over minimal diff, check terms against the glossary and claims against the code, update docs as decisions settle, and finish one branch of the design tree before starting the next.

Pass our doc stack to the grill skill (see `flow` §The doc stack): lowercase `context.md` (never `CONTEXT.md`), root `AGENTS.md` `## Contexts` (never `context-map.md`), crate-local `crates/<x>/context.md`, and sequentially numbered ADRs under root `docs/adr/`.

## 6. Acceptance criteria

Write a `## Acceptance Criteria` section using that exact heading. The claim script matches it literally and refuses the claim with `no-acceptance-criteria` if the casing differs.

For behavior changes, name the user action, its lasting effect and the failure case most likely to give a false sense of success. Every criterion must be testable as written, fit inside one PR, and name its evidence (a link, a CI test, a file and line in the diff, or a committed or published capture such as a screenshot or video).

For a measurable improvement, agree on the workload, what must stay true and how someone else can reproduce the comparison. If the baseline is unknown, make measuring it the first checkpoint. If results vary, repeat the runs and report the spread.

BAD

> ❌
> ```markdown
> - [ ] The parser handles bad input well.
>   - evidence: verified manually
> ```

GOOD

> ✅
> ```markdown
> - [ ] Malformed frames are rejected without panicking.
>   - evidence: `cargo test parser::rejects_malformed_frame`
> ```

Add a `surface:` sub-bullet whenever the evidence doesn't make the landing spot obvious (`label-contract.md` lists the four valid values).

Next, write a `## Risk` section. Its tier controls how much review `issue` spends, so pick it by what a bug would cost, never by diff size:

```markdown
## Risk
- tier: high
- why: changes how the WAL replays at boot, and a bug there loses acknowledged events
- persisted state: WAL segment layout
- intended case: the boot path replays segments the writer closed or crashed mid-append; it stops a torn tail record, not a hand-edited segment (exclusion: <journal link>)
```

The intended case names the callers, their inputs, and the promised behavior. For a guard or check, it also states which adversary it stops and which it doesn't. If the grill left a boundary unsettled, write `unresolved: <question>` instead of guessing.

- **`low`** covers work where a bug only costs a quick fix-forward (copy, log levels, docs, contained UI tweaks).
- **`high`** covers trust boundaries, persisted data that outlives a revert, CI and release workflows, and installers.
- **`standard`** covers everything else, and is the default when an issue omits `## Risk`.

If the criteria or risk tier reveal that the work should split, follow step 3's late-split rules.

## 7. Finalize

1. **Docs.** If the repo keeps a design record (`context.md`, `docs/adr/`, or whatever its instructions specify), commit the grill's doc updates to `main` in one `docs(...)` commit and push. Otherwise skip this step and note why in the journal. If any path the grill edited was already dirty at the post-scout snapshot, stop and ask rather than mixing changes. Stage only the grill's paths by name, and stop if `git status --porcelain` shows anything else changed since that snapshot.
2. **Spec.** Update the issue body for the engineer who picks this up without the conversation. Open with who's affected and what they should be able to do. Include the context, agreed approach, key decisions with ADR links and acceptance criteria. In free-text mode, or for a late split's new slice (step 3), create the issue with `FLOW_SANCTION=prep gh issue create ...`, the only command that carries that sanction.
3. **Journal.** Post one journal comment with the synthesized design, the trail of decisions, and the "considered, not adopted" list. Because step 2 wrote the issue body before this comment existed, update the `## Risk` authority link to point to the comment quoting the user's answer verbatim (this comment, unless an earlier journal comment already has it).
4. **Blocked issues.** If missing information can only come from the user or an external party, or if an unchecked premise would decide the design (step 4), add `needs-info`, post the questions, and stop per `issue` §8's "Suspending" protocol so `ready-for-agent` stays off a blocked issue.
5. **Label.** Check the issue against `label-contract.md` in the `flow` skill. Add `ready-for-agent` and remove `needs-triage`, `agent-found`, and `needs-info`.

## 8. Hand-off

Close with one concise summary line covering the outcome (`ready`, `done now`, `split`, or `needs-info`), key decisions, any docs updated, and the next command:

```text
#42 design-hardened → ready-for-agent → /flow:issue 42      (Claude Code)
#42 design-hardened → ready-for-agent → run issue #42       (Codex)
```
