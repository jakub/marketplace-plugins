---
name: delegate
description: Run a cross-family child in T3 Code via delegate_task. Read it before your first delegate_task call in a session. Use when the user says "ask Sol", "ask Codex", "ask Fable", "ask Claude", "ask Neon" or "ask Gemini".
---

# delegate

The charter says when to cross lab lines; this page says how.

- **In T3 Code**, every cross-family child runs through `delegate_task`, held to the Seat Contract by flow's child guard (`hooks/scripts/child-guard.mjs` on Claude and Codex, `hooks/scripts/agy-guard.mjs` on Antigravity).
- **Outside T3 Code**, use native same-family seats (`Agent` on Claude Code, `spawn_agent` on Codex). Never call a model CLI through the shell, where flow can't hold it.

`reference.md`, next to this file, holds the per-host tool names, Antigravity hook facts, and `codex-trust.mjs` setup.

## 1. Discover capabilities

Call `orchestrator_capabilities` once per thread before your first `delegate_task` call. Pass only a `providerInstanceId`, `model`, and option key that it advertises.

| Host | Provider instance | Effort option key | `runtimeMode` | T3 tool prefix |
|---|---|---|---|---|
| Claude | `claudeAgent` | `effort` | `auto` | `mcp__t3-code__` |
| Codex | `codex` | `reasoningEffort` | `auto` | `mcp__t3_code__` |
| Antigravity | selected instance with `driverKind: "antigravity"` | `thought_level` | `full-access` | `mcp_t3-code_` |

For Daybreak Blue, check the exact Codex model's `cyberAccessProgram` options in `orchestrator_capabilities`. Set `target.options.cyberAccessProgram` to `"daybreakBlue"` when listed. A Sol model offering only `standard` can't take that assignment. Check the alias the same way. If neither offers it, report the gap.

Before your first Codex child in a session, run the trust listing and require exit 0:

```sh
node <plugin-root>/scripts/codex-trust.mjs
```

Codex skips a hook it doesn't trust and says nothing, so on any other exit a Codex child would run with no child guard. Send no Codex children, and tell the user what the listing printed (`reference.md` §Codex hook trust has the approval steps).

The listing checks the Codex install your shell sees, which is its `CODEX_HOME` and the `codex` on its `PATH`. If the T3 Codex instance you send to runs with its own home or binary, set the same `CODEX_HOME` for the check and put that `codex` first on `PATH`. An exit 0 for one install says nothing about another.

## 2. Call `delegate_task`

Flow's parent guard checks every `delegate_task` call on all three hosts and denies any call that breaks these rules:

- **Marker.** Put `<flow-child>` alone on line 1 of `task` on every target, with no leading spaces or trailing text. Codex's prompt hook binds on that exact line, and Claude and Antigravity ignore it.
- **Mode.** Always pass `runtimeMode` explicitly (`auto` for Claude and Codex, `full-access` for every Antigravity subscription), never `inherit`. Copy the enabled provider's exact `providerInstanceId` from `orchestrator_capabilities`. The guard checks the registered driver. If it can't verify a Gemini target, stop and check the instance before delegating.
- **Parent >= child.** T3 rejects a child `runtimeMode` wider than the parent's, so spawning any Antigravity child (`full-access`) requires a full-access parent thread.
- **Role.** Pass `role: "general"` on every call. T3 prepends a role line ahead of `task` for any other role, which pushes `<flow-child>` off line 1, and a call with no role gets whatever T3's default is.
- **Worktrees.** Never pass `isolation: "worktree"` for writers or reviews, because T3 branches it from the parent's `HEAD` instead of the claimed issue branch or pinned review commit. Point writers at the claimed issue worktree under `.flow-worktrees/` and tell them to commit with `git -C <worktree> commit -m "<msg>" -- <paths>`.
- **Foreground.** Tell the child to stay in the foreground and report missing input in its reply (human question tools are denied in children).

Use `mode: "async"`. End your turn after spawning instead of polling; T3 wakes you when the child finishes. Read the child's result with `task_status` (or `t3_thread_read` if you need its full reply), and cancel a child you no longer need with `task_cancel` (never `t3_thread_interrupt`).

## 3. Read-only children and reviews

Before and after every read-only child (scout, design pass, or review), snapshot the working tree:

```sh
node <plugin-root>/scripts/tree-snapshot.mjs <worktree>
```

If the tree moved, stop and investigate before trusting the result.

For a code review on a pinned `base..head` range:

1. Resolve `base` and `head` to full commit SHAs.
2. Create a detached review worktree under the canonical checkout's `.flow-worktrees/`:
   ```sh
   git worktree add --detach <repo>/.flow-worktrees/review-<slug>-<head12> <head>
   ```
3. Put the result file inside the review worktree, at `<review-worktree>/.flow-scratch/review-<slug>.json`, and make its directory before you dispatch. The Seat Contract keeps a child's writes inside its assigned worktree, and the review worktree is the reviewer's.
   ```sh
   mkdir -p <review-worktree>/.flow-scratch
   grep -qxF '/.flow-scratch/' <repo>/.git/info/exclude || echo '/.flow-scratch/' >> <repo>/.git/info/exclude
   ```
   The file doesn't move the tree's snapshot, because `.flow-scratch/` is ignored and `tree-snapshot.mjs` skips ignored paths. The ignore comes from the `/.flow-scratch/` line in the canonical checkout's `.git/info/exclude`, which every worktree of the repository shares. An issue claim keeps that line there, so the second command changes something only in a repository no claim has run in.
4. Give the reviewer the assigned worktree, its only writable directory (`.flow-scratch/` inside it), the exact result path and the brief from `babysit` §Rounds. Include the full `REVIEW_INSTRUCTION` exported by `lib/review-contract.mjs` and the result format below. A delegated reviewer doesn't load `reader.md`. Have it write the result once with a shell redirect. Example of one finding in a tiny diff:

   ```json
   {
     "base": "<base-sha>",
     "head": "<head-sha>",
     "findings": [
       {
         "severity": "high",
         "in_scope": true,
         "title": "invalid filters truncate an existing export",
         "file": "src/export.rs",
         "line": 42,
         "obligation": "the export command promises to leave existing files intact on invalid input (help text)",
         "trigger": "a stock CLI user retries export with a malformed filter and a writable existing file. opening the output precedes validation.",
         "impact": "the CLI reports failure but the previous export is now empty. recovery requires a backup.",
         "basis": "reproduced",
         "probe": {
           "command": "printf '%410s' x > .flow-scratch/out && (./export --filter '(' --out .flow-scratch/out; echo exit $?; wc -c .flow-scratch/out)",
           "observed": "exit 2, invalid filter, output size fell from 410 bytes to 0"
         }
       }
     ],
     "coverage": { "read": ["src/export.rs"], "partial": [], "unopened": [] }
   }
   ```

   Copy the full `base` and `head` SHAs from the brief. Use exactly these fields. Severity is `critical`, `high`, `medium` or `low`. Basis is `reproduced`, `code-path` or `grounded-unresolved`. Use repository-relative paths and list each file once as read whole, read in part or unopened. Return an empty findings array when nothing meets the bar.
5. After the child finishes, check that the review worktree still sits on the pin, then snapshot it again:
   ```sh
   git -C <review-worktree> rev-parse HEAD    # must print <head-sha>
   ```
   A reviewer that checked out another commit read another change. If `HEAD` isn't the pin or the snapshot moved, discard the result and run the review again.
6. Verify coverage from the file on disk (never from retyped chat text):
   ```sh
   node <plugin-root>/scripts/review-check.mjs --base <base-sha> --head <head-sha> --result <result-file> --repo <review-worktree>
   ```
7. Act on the exit code and the JSON report (`unaccounted`, `insufficient`, `binary`, and `findings` summary counts: `total`, `in_scope`, `out_of_scope`, `probed`, `by_basis`, `by_severity`):
   - **Exit 0** (`unaccounted` and `insufficient` both empty; `binary` paths are listed apart and outside the required set): the review is complete. Triage the actual findings per `babysit`. The counts say what reviewers reported, not which claims held up.
   - **Exit 1** (`unaccounted` or `insufficient` non-empty): keep the findings it found, and never count `partial`, `unopened`, or missing paths as reviewed. Run one scoped follow-up review on those paths at the same `base` and `head`, with a result file of its own, then pass both files: `--result <first> --result <follow-up>`. A path one result reads whole completes another that left it partial, unopened, or out. Step up a rung on a second gap.
   - **Exit 2** (bad usage, missing or invalid JSON, a `reproduced` finding missing `probe.command`, any finding missing `probe.observed`, or a result whose `base` and `head` aren't this range's full SHAs): rerun once with the error, then step up a rung.
8. When you're done, copy out any result file you still need (in an `issue` run, to the issue worktree's `.flow-scratch/`), then remove the detached review worktree with `git worktree remove <review-worktree>`. Git removes ignored files with the worktree and doesn't warn, so a result file left inside is gone.
