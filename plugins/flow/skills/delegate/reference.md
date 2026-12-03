# delegate reference

Per-host tool names, Antigravity hook facts, and Codex trust setup. Nothing here is needed for a normal `delegate_task` call; read the section that matches the failure or setup step you hit.

## Per-host tool names (measured 2026-12-02)

Fixtures live under `test/flow/fixtures/cp0/`.

| Host | T3 MCP prefix | Child spawn tools denied | Question tools denied | Shell tool (command field) |
|---|---|---|---|---|
| Claude | `mcp__t3-code__` | `Agent`, `Task`, `Workflow`, `SendMessage`, `CronCreate`, `RemoteTrigger`, `ScheduleWakeup` | `AskUserQuestion` | `Bash` (`command`) |
| Codex | `mcp__t3_code__` | `spawn_agent`, `*spawn_agent` (e.g. `collaborationspawn_agent`), `collaboration*` | `request_user_input`, `request_user_input_async` | `Bash` (`command`) |
| Antigravity | `mcp_t3-code_` | `invoke_subagent`, `define_subagent`, `manage_subagents`, `send_message`, `run_workflow`, `swarm`, `schedule` | `ask_question`, `send_to_user` | `run_command` (`CommandLine`) |

- **Child MCP allowlist.** A delegated child may call only these six T3 read tools (under its host's prefix): `read_issue`, `list_issues`, `pull_request_read`, `pull_request_list`, `read_pull_request_guide`, and `ci_logs`. Claude children also get Context7's `mcp__claude_ai_Context7__resolve-library-id` and `mcp__claude_ai_Context7__query-docs`. Every other MCP tool and unprefixed MCP resource tool is denied.
- **Codex 0.173.0 code mode.** Nested calls still trigger PreToolUse under the nested tool's name. `collaborationspawn_agent` arrives with an encrypted `tool_input.message`, so the guard matches by tool name only.
- **Role signal.** Claude and Antigravity hooks see `T3CODE_THREAD_ID` (`thread:delegated-task:...` in a child, `mcp:...` in a launched thread, UUID in a UI thread). Codex runs one shared `codex app-server`, so `T3CODE_THREAD_ID` is unset in Codex hooks; the `<flow-child>` marker on line 1 binds the session in `UserPromptSubmit`.
- **Child guard posture.** The shell rules are a guardrail against plain forms (`git push`, `gh` writes, `claude`, `codex`, `agy`, `antigravity`, `acp-mcp-call`), not a sandbox. Quoted or built commands and raw network egress are not caught.

## Antigravity (agy) hook facts

Measured on T3's bundled agy `cli-1.5.13` (2026-12-02, `test/flow/fixtures/cp0/agy-pretooluse-cases.json`):

- PreToolUse must print an explicit `{"decision":"allow"}` or `{"decision":"deny","reason":"..."}`. Printing `{}` denies the call with an empty reason.
- A crash, non-zero exit, timeout, or malformed stdout blocks the call (fail-closed).
- `ask` runs without prompting under `full-access`, and under `approval-required` no prompt appeared either. Publication commands that Claude asks about are therefore denied on agy.
- agy runs a plugin's hooks with `process.cwd()` set to the directory holding `hooks.json`. `agy-guard.mjs` reads the repository directory from the hook payload's `cwd` (falling back to `workspacePaths[0]`).
- `hooks/claude.json` and `claude/agents/` live off agy's scan paths because `agy plugin validate --strict` rejects Claude's comma-string `tools:` frontmatter and warns on `hooks/hooks.json`.

## Codex hook trust (`codex-trust.mjs`)

Codex skips any hook it does not trust without warning, and it untrusts every flow hook whenever any file in the installed plugin changes (reinstall or cache edit). Run this with the user present after every install or reinstall of `flow@jakub` on Codex:

1. List flow's Codex hooks and their content-bound digest:
   ```sh
   node <plugin-root>/scripts/codex-trust.mjs
   ```
   A plain listing exits 0 only when every flow hook is already trusted and enabled; otherwise it exits 1 with `trusted: false`.
2. Show the user the hook list and digest.
3. With the user's approval, write trust bound to that exact digest:
   ```sh
   node <plugin-root>/scripts/codex-trust.mjs --write --expect <digest>
   ```
   The script re-reads the keys, hashes the entire installed plugin tree, writes only flow's keys to `config.toml` (preserving unrelated keys and any `enabled = false` settings), and verifies in a fresh Codex process.

Error kinds:
- `HOOKS_CHANGED`: a plugin file or hook changed between listing and `--write`. Nothing was written; list again and show the user.
- `HOOKS_MISMATCH`: the installed Codex copy does not match this script's `hooks/codex.json`, or the tree contains a symlink or unreadable entry. Reinstall so hosts match.
- `CONFIG_CHANGED`: `config.toml` changed during the write. Re-run.
- `HOOKS_UNTRUSTED`: the fresh Codex verification still read an untrusted hook.

Never run `codex-trust.mjs` from a hook or session startup.

## Custom models in T3

`delegate_task` accepts only models and options advertised by `orchestrator_capabilities`. To add a model T3 does not list by default (such as `claude-mythos-5-2`), append `{slug, name, capabilities: {optionDescriptors: [...]}}` to `providerInstances.<instance>.config.customModels` in `~/.t3/userdata/settings.json`. Never write `capabilities: null`; T3 disables the provider instance until fixed.
