---
name: issue
description: Implement one ready-for-agent issue hands-off, through a pushed, reviewed, evidenced PR, then hand it to babysit. Never merges. Use when the user asks to run a specific issue number. Never start it from a finished prep, a defect you found, or a survey.
allowed-tools: Bash(gh:*), Bash(git:*), Bash(ls:*), Bash(rg:*), Bash(node:*), Read, Edit, Write, TaskOutput, TaskStop, PushNotification, Agent, SendMessage, AskUserQuestion, Skill, mcp__t3-code__orchestrator_capabilities, mcp__t3-code__delegate_task, mcp__t3-code__task_status, mcp__t3-code__task_cancel, mcp__t3-code__t3_thread_read, mcp__t3-code__pull_request_read
---

# issue

If the user triggered this, they aren't watching. You own the issue from claim through a pushed, reviewed, evidenced PR, then hand it straight to `babysit`. You never merge and never retire the worktree (`land` owns both; a chain land grant lets `babysit` hand the clean PR to `land`). See `reference.md` beside this file for claim refusal and retry rules, early checkpoint review details, and the 5-step suspension protocol.

Own delivery. A small fix can go straight from reproduction to implementation and independent review. A risky change might need a design challenge or several writers. Decide what the issue needs and keep the original acceptance criteria in reach.

## Who can start it

- An explicit issue number (`/flow:issue 42`, "run issue #42", or naming it in words).
- The user saying yes to a `prep` hand-off.
- A `chain` starting prompt naming the issue, any land grant, and claim flags.

A hand-off line that merely mentions this stage isn't an invocation. Abort cleanly on any non-positive integer. If `#N` appears inside an unrelated request, ask which one the user means.

**Done** means an open PR that is pushed, reviewed, evidenced, linked with `Closes #N`, and handed directly to `babysit` without asking.

Use `writing:technical-writing` if available to draft the PR, or write it directly. Lead with the problem, the fix, and what deserves scrutiny.

- Under `## Risk`, give the tier, why it applies, any tripwires, and the unchanged `- intended case:` line.
- Under `## Revert`, explain how to roll back under the repo's data policy. If there's no stated policy, assume a code revert alone can't undo persisted-state changes.

BAD

> ❌ `## Revert` Revert the squash commit.

GOOD

> ✅ `## Revert` Not clean. `git revert` restores the code, but WAL segments written by this build keep the new layout, and trawl is forward-only. Back up the WAL directory before upgrading. To roll back, stop trawld, restore the backup, and start the old build.

**Escalation** is the other valid exit: label `needs-info`, `needs-human`, or `needs-rebase`, comment what's blocking, and stop per `reference.md` §Suspending.

## 1. Preflight

Before modifying anything or spawning seats, verify that cross-lab delegation works:

- **In T3 Code**, call `orchestrator_capabilities` and confirm every provider you need for implementation and independent review reports `canRunCrossProviderChildTask: true`, with write access to `<repo>/.flow-worktrees/`. Also confirm your parent `runtimeMode` is at least as wide as any child you will spawn (`full-access` is required to spawn a Gemini child on any Antigravity subscription). Before claiming, pass `delegate` §1's Codex trust check, `node <plugin-root>/scripts/codex-trust.mjs` with exit 0. Codex skips an untrusted hook and says nothing, so without that exit a Codex child would run unheld.
- **Outside T3 Code**, cross-family delegation isn't available. Because `issue` requires cross-family review, stop before claiming or changing anything and tell the user to run it in T3 Code.

If a required route fails preflight, stop without writing anything. A failed start must leave the issue claimable. Never waive independent review.

## 2. Claim

GitHub assignment isn't a claim. Origin decides ownership via a tag push handled by `scripts/issue-claim.mjs`, run from the canonical checkout:

```bash
node <plugin-root>/scripts/issue-claim.mjs claim <N> [--kind feat|fix|chore] [--expect-body <sha256>] [--require-ancestor <sha>]...
```

Pass any `--expect-body` and `--require-ancestor` flags from a `chain` prompt unchanged. On `claimed`, record `base`, `branch`, `worktree`, `head`, and `acDigest` (judge the run against that acceptance-criteria snapshot) and post the pre-flight journal comment. For `refused`, `held`, or `unknown` (including the 5 s / 15 s / 45 s retry schedule), follow `reference.md` §Claim outcomes and retries.

## 3. Journal

Record enough for another session to resume safely.

- At claim, record the base, AC digest, risk, planned review and exactly which checks CI will run (inv.3).
- As decisions change, record tripwires, forks, stale answers, blockers and each fix batch with its cumulative count. Group duplicate findings. Keep the reviewed head, reviewer, evidence and disposition for each distinct claim.
- At handoff, link the evidence ledger, final review coverage, remaining limitations and fix count.

Re-read live state after any interruption. A journal records what happened. Only the user can grant authority.

## 4. Deliver the change

Start with how you'll observe success and a meaningful failure. On a chain, check the spec against each parent's merged diff before building on it. A conflict goes back as `needs-info`. Resolve small implementation choices here. Return a genuinely open design to `prep`.

Split work where it helps you check a premise early or run independent changes together. Give each checkpoint an owner, scope, dependencies and a check. Start dependents only when parent commits and checks are verified on the run branch. If a premise changes, pause or steer dependent work and recheck it before counting it done.

Before any review fix batch, including early reviews, use `babysit` §Rounds to gather feedback from the PR if it exists and triage it alongside local results. Carry the same budget through handoff. Once review and evidence are complete, push the reviewed head, open or update the PR and hand it to `babysit`.

## 5. Invariants

1. **Independent coverage.** Every changed file gets adversarial review from a family that didn't write it. Different families may cover different files. Inspect binary changes directly since the checker sets them aside.
2. **Review the promise.** Use `babysit` §Rounds for the brief and §Triage for every finding, including a failing reviewer test. Give reviewers the primary spec so they can challenge a mistaken brief.
3. **Verify checks on the synced head.** CI counts as green only on a synced head (`local SHA == PR headRefOid`) that you read directly. Before pushing, run checkpoint tests and the commands in the repo's `AGENTS.md`/`CLAUDE.md`. Leave remaining suites to CI only if pre-flight mapped the exact job and matrix, and run any skipped, path-filtered, or unreadable CI job locally before calling the head validated. If the repo has no CI, run everything locally (`land` still refuses `ci-unknown`).
4. **Reproducible evidence per criterion.** Every acceptance criterion gets a verdict and a pointer in the PR evidence ledger that runs from the merged repo alone (a test, script, or committed artifact).
5. **Clean review.** One clean cross-family pass for `low` and `standard` risk. Default to `standard`. For `high`, require two consecutive clean passes from different seats on that head, including a security reviewer. Each pass must cover the full pinned diff and pass `review-check.mjs` (`delegate` §3). Use `babysit` §Rounds for the shared limit. An early review can catch a bad premise but never counts as final coverage (`reference.md` §Early checkpoint review).
6. **One writer per file.** Give concurrent writers disjoint file ownership and stage paths explicitly. Put uncommitted scratch in `<wt>/.flow-scratch/` (git-ignored and retired by `land`), never `/tmp`. Delegated T3 writers commit their own paths with `git -C <wt> commit -m "<msg>" -- <paths>`.
7. **Missing results.** Follow the charter for refusals. A missing result leaves the work unverified. If you can't obtain a required review, suspend and say which check is missing.
8. **Check the work.** Verify seat claims against `git -C <wt> log`, status and the relevant output. Snapshot before and after each read-only child. Use detached worktrees and result files for reviews (`delegate` §3).

## 6. Seats

Each seat gets a bounded assignment and no authority to add requirements.

- **In T3 Code**, use `delegate` across families. Use native seats for same-family work when possible.
- **In Claude Code**, use `flow:implementer` or `flow:reader`.
- **In Codex**, use `followup_task` with verified state to resume a finished worker.

## 7. Tripwires

Each tripwire raises the risk tier by one step, triggers a seat and round rethink, and gets journaled as an event. Nothing ever lowers the tier mid-run.

- Touching an unmentioned trust boundary (auth, parsing, shell/SQL/template construction, secrets) jumps the tier straight to **`high`**.
- The diff grows past roughly 2× the planned file count.
- Fix rounds keep churning on the same area even after re-triaging against the intended case.
- Reviewers from two families strongly disagree on the same code. Settle the disputed premise with a targeted check or an independent tie-breaker.

## 8. Forks and escalation

Own reversible implementation choices. Journal significant ones and their reasons. Ask before changing the approved scope, supported behavior, product direction or trust model. A reviewer's agreement can't authorize who may reach a resource or what an unattended tool may publish.

Use `needs-info` for missing requirements and `needs-human` for authority, contested risk or an exhausted fix budget with unresolved work. If a user decision would end the turn, suspend before asking. Follow `reference.md` §Suspending for every blocking exit.
