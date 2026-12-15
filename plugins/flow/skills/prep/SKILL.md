---
name: prep
description: Turn an idea or existing issue into a ready-for-agent spec. Use only when the user asks to prep or grill that work.
allowed-tools: Bash(gh:*), Bash(git:*), Bash(ls:*), Bash(rg:*), Bash(node:*), Read, Edit, Write, Skill, AskUserQuestion, Agent, SendMessage, TaskOutput, mcp__t3-code__orchestrator_capabilities, mcp__t3-code__delegate_task, mcp__t3-code__task_status, mcp__t3-code__task_cancel, mcp__t3-code__t3_thread_read
---

# prep

Someone will pick up this issue without the conversation. Put the agreed work in the body and the reasons for decisions in journal comments. Ask about choices that change the outcome. Record worthwhile alternatives you ruled out and why. Leave loose ends out of the tracker.

Prep changes specs and docs. Only the shortcut in step 3 allows implementation or a worktree.

## 1. Entry

Use the issue the user named. Clarify an ambiguous reference before editing. For a new idea, start with the duplicate search.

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

Take a `tree-snapshot.mjs` reading before and after scouting, before any edits. Investigate changes and journal untracked nested repos. Give scouts and design reviewers the primary sources and read-only access per `delegate` §3. Use T3 Code for cross-family work.

## 3. Decide what fits in one PR

If the criteria are obvious and no design choice remains, offer a shortcut once. Wait for an explicit yes.

- An existing issue can go straight to `issue` if it already has `ready-for-agent` and still meets the contract.
- A small free-text request can go straight to a single commit on `main` without a ticket.

Recommend a split if one PR would be too large, or if parts can ship and be tested independently. Split by behavior a user can exercise. For example, separate importing a file from exporting one. Keep the parser and its CLI together.

If you spot the split now, prep each part separately before creating issues. If it emerges during design, get approval and ask which part keeps the original issue. Finish the shared design here, then settle each part's questions, criteria and risk separately. Create the extra issues in step 7.

## 4. Settle the design

If the approach is clear, verify the premises and move on. When two approaches have different consequences, compare them against the same intended case. For a costly or hard-to-reverse choice, consider an independent proposal from another family. Give independent reviewers the same evidence without revealing each other's answers. Ask what requirement each objection protects and what would break. Recommend a choice and explain the tradeoff.

Check every design-critical premise against pinned source or a read-only command. Record the revision, input and result. If you need code to find out, agree on a first checkpoint, a pass condition and what to do if it fails. Block prep if that result would choose the design and the user hasn't agreed what happens next.

When someone acts on a verdict like “safe” or “ready,” establish what it proves, what evidence supports it and what needs a separate check. Make sure the fixture reproduces the conditions that matter to that caller. For example, verifying a backup's checksum leaves open whether you can restore it.

Record routine choices yourself. Ask the user who may reach a resource, what an unattended tool may read or publish and which risks they accept. This includes exclusions for [protected review topics](../babysit/SKILL.md#triage). Quote the decision in the journal and link it from `## Risk`. Recheck the issue body and `HEAD` before acting on an answer. If either moved, confirm the decision against the new state.

## 5. Grill

Use `writing:technical-writing` if available when drafting decisions and the issue body. Otherwise write them directly. Finish editing before hand-off because the claim pins the exact acceptance criteria.

For remaining choices, use `grill-with-docs` (`Skill` in Claude Code or `$grill:grill-with-docs` in Codex). If unavailable, say so and ask one question at a time. Recommend the option that protects correctness and settle each decision before moving on. Check terms against the glossary and claims against the code. Update docs as decisions settle.

Give the grill skill the repo's conventions from [the doc stack](../flow/SKILL.md#the-doc-stack), including lowercase `context.md` and numbered ADRs in `docs/adr/`.

## 6. Acceptance criteria

Write `## Acceptance Criteria` exactly. Put one `- [ ]` per criterion at the left margin, indent its details and keep other prose under a separate heading. Claim and review number the items in order. A missing heading or ambiguous checklist stops the claim with `no-acceptance-criteria`.

For behavior changes, name the user action, its lasting effect and the failure case most likely to give a false sense of success. Write each criterion as a `- [ ]` item with an `evidence:` sub-bullet. Name a check someone can repeat and the result a reviewer will be able to open in a browser.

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

Choose the `## Risk` tier by what a bug would cost. It sets the review required in `issue`.

```markdown
## Risk
- tier: high
- why: changes how the WAL replays at boot, and a bug there loses acknowledged events
- persisted state: WAL segment layout
- intended case: the boot path replays segments the writer closed or crashed mid-append; it stops a torn tail record, not a hand-edited segment (exclusion: <journal link>)
```

The intended case names the callers, their inputs, and the promised behavior. For a guard or check, it also states which adversary it stops and which it doesn't. Mark an unsettled boundary `unresolved: <question>` and keep the issue blocked until the user decides.

- **`low`** covers work where a bug only costs a quick fix-forward (copy, log levels, docs, contained UI tweaks).
- **`high`** covers trust boundaries, persisted data that outlives a revert, CI and release workflows, and installers.
- **`standard`** covers everything else, and is the default when an issue omits `## Risk`.

If the criteria or risk tier reveal that the work should split, follow step 3's late-split rules.

## 7. Finalize

1. Commit agreed design docs to `main` in one `docs(...)` commit and push with authorization. Stage only named paths. Stop if those files were dirty after scouting or anything else changed since then. If the project keeps no design docs, note that in the journal.
2. Update the issue body with the goal, context, approach, decision links, criteria and risk. For new work or an approved late split, use `FLOW_SANCTION=prep gh issue create ...`. Scope that variable to the creation command.
3. Post the decisions and rejected alternatives in a journal comment. Update `## Risk` to link to the user's exact exclusions recorded in the journal.
4. If missing information or an unchecked premise still determines the design, keep `ready-for-agent` off the issue. Add `needs-info`, post the questions and follow [suspension](../issue/reference.md#suspending-a-run).
5. Check the [six requirements](../flow/label-contract.md#the-ready-for-agent-contract). Only then add `ready-for-agent` and remove `needs-triage`, `agent-found` and `needs-info`.

## 8. Hand-off

Report the outcome, key decisions and docs changed. For a ready issue, give the next command and wait for the user to start it.

> #42 is ready. The importer rejects malformed frames and keeps the previous export. See ADR 19. To start, say “run issue #42” or use `/flow:issue 42` in Claude Code.
