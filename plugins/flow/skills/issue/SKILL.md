---
name: issue
description: Take a ready-for-agent issue through independent review to an open PR and hand it to babysit. Use only for a specific issue the user or a confirmed chain asks you to run.
allowed-tools: Bash(gh:*), Bash(git:*), Bash(ls:*), Bash(rg:*), Bash(node:*), Read, Edit, Write, TaskOutput, TaskStop, Agent, SendMessage, AskUserQuestion, Skill, mcp__t3-code__orchestrator_capabilities, mcp__t3-code__delegate_task, mcp__t3-code__task_status, mcp__t3-code__task_cancel, mcp__t3-code__t3_thread_read, mcp__t3-code__pull_request_read
---

# issue

The user expects a reviewed PR they can check without following the run. Keep the original acceptance criteria in reach. A small fix may need only a reproduction, a patch and an independent review. Challenge risky assumptions before building on them.

## Who can start it

Start on an explicit request to run a positive issue number, a yes to a `prep` handoff, or a confirmed `chain` prompt naming the issue and claim flags. A mention of an issue or a suggested next command grants nothing.

## What the PR needs

Link it with `Closes #N`. Put the evidence for each criterion in the PR (invariant 4). Hand the pushed, reviewed PR directly to `babysit`. Only `land` merges and retires the worktree.

Use `writing:technical-writing` if available to draft the PR, or write it directly. Lead with the problem, the fix, and what deserves scrutiny.

- Under `## Risk`, give the tier, why it applies, any tripwires, and the unchanged `- intended case:` line.
- Under `## Revert`, explain how to roll back under the repo's data policy. If there's no stated policy, assume a code revert alone can't undo persisted-state changes.

BAD

> ❌ `## Revert` Revert the squash commit.

GOOD

> ✅ `## Revert` `git revert` restores the code. The previous build can’t read new WAL segments. Back up the WAL directory before upgrading. To roll back, stop trawld, restore the backup, and start the old build.

## 1. Preflight

Check before any writes or delegation. If a route fails, leave the issue unclaimed and report what's missing.

- **In T3 Code**, follow `delegate` §1, including the Codex trust check before claiming. Verify `canRunCrossProviderChildTask: true` for required providers, write access to `<repo>/.flow-worktrees/` and enough parent permissions for every planned child.
- **Outside T3 Code**, stop and direct the user to T3 Code. This stage requires independent cross-family review.

## 2. Claim

Run the claim from the canonical checkout. The tag push decides which run owns the issue. The command also publishes the initial branch and updates the issue, so check authorization first. For a chain, use the explicit GitHub approval in your starting prompt through `babysit`, including journal entries before fix batches and pushes after review. Keep its limits across wakes. A land grant alone only covers merging.

```bash
node <plugin-root>/scripts/issue-claim.mjs claim <N> [--kind feat|fix|chore] [--expect-body <sha256>] [--require-ancestor <sha>]...
```

Pass `--expect-body` and `--require-ancestor` from a chain prompt unchanged. On `claimed`, record `base`, `branch`, `worktree`, `head` and `acDigest`. Keep the original body at `<worktree>/.flow-scratch/issue.md` intact. The claim saved it there and hashed its `## Acceptance Criteria` section for review. For any other result, follow [claim outcomes and retries](reference.md#claim-outcomes-and-retries).

## 3. Journal

Record enough for another session to resume safely.

- At claim, record the base, criteria digest, risk, planned review and exactly which checks CI will run (inv.3).
- As decisions change, record risk changes, decisions, stale answers, blockers and each fix batch with its cumulative count. Group duplicate findings. Keep the reviewed head, reviewer, evidence and disposition for each distinct claim.
- At handoff, link the evidence ledger, final review coverage, remaining limitations and fix count.

Re-read live state after any interruption. A journal records what happened. Only the user can grant authority.

## 4. Deliver the change

Start with how you'll observe success and a meaningful failure. On a chain, check the spec against each parent's merged diff before building on it. A conflict goes back as `needs-info`. Resolve small implementation choices here. Return a genuinely open design to `prep`.

Split work where it helps you check a premise early or run independent changes together. Give each checkpoint an owner, scope, dependencies and a check. Start dependents only when parent commits and checks are verified on the run branch. If a premise changes, pause or steer dependent work and recheck it before counting it done.

Before any review fix batch, including early reviews, use `babysit` §Rounds to gather feedback from the PR if it exists and triage it alongside local results. Carry the same budget through handoff. Once review and evidence are complete, push the reviewed head, open or update the PR and hand it to `babysit`.

## 5. Invariants

1. **Independent coverage.** Every changed file gets adversarial review from a family that didn't write it. Different families may cover different files. Inspect binary changes directly since the checker sets them aside.
2. **Review the promise.** Require [spec conformance](../delegate/conformance.md) on the first complete implementation. A whole feature can be missing from a fully reviewed diff. Use `babysit` §Rounds for both briefs and §Triage for every gap, including a failing reviewer test.
3. **Verify checks on the synced head.** CI counts as green only on a synced head (`local SHA == PR headRefOid`) that you read directly. Before pushing, run checkpoint tests and the commands in the repo's `AGENTS.md`/`CLAUDE.md`. Leave remaining suites to CI only if pre-flight mapped the exact job and matrix, and run any skipped, path-filtered, or unreadable CI job locally before calling the head validated. If the repo has no CI, run everything locally (`land` still refuses `ci-unknown`).
4. **Reproducible evidence per criterion.** Reconcile the independent verdicts with the writer's evidence before opening the PR. Use one row per original criterion in the PR evidence ledger. Give the verdict, a test, script or artifact available from the merged repo, and a browser link to the result. For UI changes follow `babysit` §Show it.
5. **Clean review.** One clean cross-family pass for `low` and `standard` risk. Default to `standard`. For `high`, require two consecutive clean passes from different seats on that head, including a security reviewer. Each pass must cover the full pinned diff and pass `review-check.mjs` (`delegate` §3). Use `babysit` §Rounds for the shared limit. An early review can catch a bad premise but never counts as final coverage (`reference.md` §Early checkpoint review).
6. **One writer per file.** Give concurrent writers disjoint file ownership and stage paths explicitly. Put uncommitted scratch in `<wt>/.flow-scratch/` (git-ignored and retired by `land`), never `/tmp`. Delegated T3 writers commit their own paths with `git -C <wt> commit -m "<msg>" -- <paths>`.
7. **Missing results.** Follow the charter for refusals. A missing result leaves the work unverified. If you can't obtain a required review, suspend and say which check is missing.
8. **Check the work.** Verify seat claims against `git -C <wt> log`, status and the relevant output. Snapshot before and after each read-only child. Use detached worktrees and result files for reviews (`delegate` §3).

## 6. When risk changes

Journal each trigger, raise the tier one step and check what review the new tier requires. Never lower it or reset the fix count.

- Touching an unmentioned trust boundary (auth, parsing, shell/SQL/template construction, secrets) jumps the tier straight to **`high`**.
- The diff grows past roughly 2× the planned file count.
- Repeated fixes miss the same failure after you recheck the intended case.
- Reviewers from two families strongly disagree on the same code. Settle the disputed premise with a targeted check or an independent tie-breaker.

## 7. When you need the user

Own reversible implementation choices. Journal significant ones and their reasons. Ask before changing the approved scope, supported behavior, product direction or trust model. A reviewer's agreement can't authorize who may reach a resource or what an unattended tool may publish.

Use `needs-rebase` for conflicts with the moved base, `needs-info` for missing requirements and `needs-human` for authority, contested risk or an exhausted fix budget with unresolved work. Label the issue, explain the blocker in a comment and [suspend the run](reference.md#suspending-a-run) before asking.
