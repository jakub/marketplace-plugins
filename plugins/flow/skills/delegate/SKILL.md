---
name: delegate
description: Run a cross-family task in T3 Code. Read before the first delegate_task call, including when the user asks another model for advice or review.
---

# delegate

A child gets the task you send it. Include the original requirement, the question to answer, the working directory and how to check the result.

Outside T3 Code, use native same-family seats only. If a stage requires cross-family review, stop before changing anything.

## 1. Discover capabilities

Read `orchestrator_capabilities` once per thread. Use the enabled account's exact `providerInstanceId`, model and effort key. Refresh after an error or a provider change the user requests. If a requested model is missing, tell the user.

| Target | Effort key in `target.options` | `runtimeMode` |
|---|---|---|
| Claude | `effort` | `auto` |
| Codex | `reasoningEffort` | `auto` |
| Antigravity | `thought_level` | `full-access` |

For Daybreak Blue, use `orchestrator_capabilities` with `search: "sol"` for discovery. The default list can omit older releases. On the selected Codex account, keep only versioned Sol IDs that list both `daybreakBlue` under `cyberAccessProgram` and `xhigh` under `reasoningEffort`. Pick the newest eligible release by version. If none qualifies, report the gap.

Set `target.model` to that ID and `target.options.cyberAccessProgram` to `"daybreakBlue"` explicitly. For example, if `gpt-6.2-sol` offers only `standard` and `gpt-6-sol` is the newest eligible release, use `gpt-6-sol` at `xhigh`. Check the returned model and access option before counting the seat.

Before the first Codex child, run `node <plugin-root>/scripts/codex-trust.mjs` with that account's `CODEX_HOME` and `codex` first on `PATH`. Codex silently skips untrusted hooks. Require exit 0. Otherwise stop Codex dispatch, show the listing and follow [Codex hook trust](reference.md#codex-hook-trust).

## 2. Call `delegate_task`

- Set `role: "general"` and put `<flow-child>` alone on line 1 of `task`. Another role can prepend text and prevent Codex from recognizing a child.
- Pass `runtimeMode` explicitly from the table. T3 limits children to the parent's permissions. Every Gemini subscription needs a full-access parent and a locally registered Antigravity account. If Flow can't verify the driver, check the selected ID.
- Use shared isolation for claimed work and pinned reviews. T3's `worktree` option starts from the parent's commit. Give writers their assigned issue worktree and paths. Have them commit with `git -C <worktree> commit -m "<msg>" -- <paths>`.
- Ask the child to stay in the foreground and return missing inputs to you. Only the parent can ask the user.

Use `mode: "async"` and follow the returned `next`. T3 wakes you on completion. Read the result with `task_status` or the full reply with `t3_thread_read`. Cancel unused tasks with `task_cancel`. Start a fresh task for each independent review or recheck.

## 3. Read-only children

For a code review, [prepare a detached worktree and check the result](review.md). For every read-only child, including scouts and design reviewers, run this before and after the task.

```sh
node <plugin-root>/scripts/tree-snapshot.mjs <worktree>
```

If the snapshot changed, find out why before relying on the answer.
