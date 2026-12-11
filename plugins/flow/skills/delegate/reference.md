# delegate reference

Per-host tool names, Antigravity hook facts, and Codex trust setup. Nothing here is needed for a normal `delegate_task` call; read the section that matches the failure or setup step you hit.

## Per-host tool names (measured 2026-12-02)

Fixtures live under `test/flow/fixtures/cp0/`. The tables in `lib/child-policy.mjs` are the source; a name marked † ships in its CLI but hasn't appeared in a live hook payload yet.

What a delegated child is denied, by tool name:

| Host | T3 MCP prefix | Tools that start or drive an agent | Question tools | MCP resource tools |
|---|---|---|---|---|
| Claude | `mcp__t3-code__` | `Agent`, `Task`, `Workflow`, `SendMessage`, `CronCreate`, `RemoteTrigger`, `ScheduleWakeup` | `AskUserQuestion` | `ListMcpResourcesTool`, `ReadMcpResourceTool`, `ReadMcpResourceDirTool` |
| Codex | `mcp__t3_code__` | any name that starts with `collaboration`, or ends in `spawn_agent`, `spawn_agents_on_csv`†, `send_input`†, `resume_agent`†, `wait_agent`†, `close_agent`†, `followup_task`† or `send_message`† | `request_user_input`, `request_user_input_async` | `list_mcp_resources`, `list_mcp_resource_templates`, `read_mcp_resource` |
| Antigravity | `mcp_t3-code_` | `invoke_subagent`, `define_subagent`†, `manage_subagents`†, `send_message`†, `run_workflow`†, `swarm`†, `schedule`†, and any `browser_*` name that holds `agent`† | `ask_question`, `send_to_user`†, `notify_user`† | `list_resources`†, `list_resource_templates`†, `read_resource`†, `call_mcp_tool`† |

A Claude child is also denied `Monitor`, which runs a command in the background where no shell rule reads it.

Where each host hands text to a shell or names a file, which is what the shell rules and the protected-file rule read:

| Host | Shell text (field) | File writes (field) |
|---|---|---|
| Claude | `Bash` (`command`) | `Edit` and `Write` (`file_path`), `NotebookEdit` (`notebook_path`) |
| Codex | `Bash` (`command`), and any name ending in `write_stdin`† (`chars`) | `apply_patch` (every target in the patch) |
| Antigravity | `run_command` (`CommandLine`), and `manage_task`† with Action `send_input` and `send_command_input`† (`Input`, `Text` or `CommandLine`) | `write_file` and `edit_file` (`Path`), and `write_to_file`†, `replace_file_content`† and `multi_replace_file_content`† (`TargetFile` or `AbsolutePath`) |

- **Child MCP allowlist.** A delegated child may call only these six T3 read tools (under its host's prefix): `read_issue`, `list_issues`, `pull_request_read`, `pull_request_list`, `read_pull_request_guide`, and `ci_logs`. Claude children also get Context7's `mcp__claude_ai_Context7__resolve-library-id` and `mcp__claude_ai_Context7__query-docs`. Every other MCP tool and unprefixed MCP resource tool is denied.
- **Codex 0.173.0 code mode.** Nested calls still trigger PreToolUse under the nested tool's name. `collaborationspawn_agent` arrives with an encrypted `tool_input.message`, so the guard matches by tool name only. That name joins a namespace to the tool with nothing between, which is why Codex's agent tools are matched by suffix.
- **Role signal.** Claude and Antigravity hooks see `T3CODE_THREAD_ID` (`thread:delegated-task:...` in a child, `mcp:...` in a launched thread, UUID in a UI thread). Codex runs one shared `codex app-server`, so `T3CODE_THREAD_ID` is unset in Codex hooks; the `<flow-child>` marker on line 1 binds the session in `UserPromptSubmit`. A bound session stays bound: its index file is never removed.
- **Child shell rules.** In a child's shell text the guard denies `git push`, every `gh` call that isn't a read, the model CLIs (`claude`, `codex`, `gemini`, `agy`, `antigravity`, `acp-mcp-call`), the same CLIs as the package a runner names (`@anthropic-ai/claude-code`, `@openai/codex` or `@google/gemini-cli`, with any `@version`, behind `npx`, `npm exec`, `bunx`, `pnpx`, `pnpm dlx`, `pnpm exec` or `yarn dlx`), and a run of a flow executor that changes something: `land-merge.mjs`, `evidence-push.mjs`, `issue-claim.mjs`, every `lint-actions.mjs` verb but `survey`, `codex-trust.mjs --write`, and `install-agy.mjs` without `--dry-run`. It reads the command behind `VAR=value` and `VAR+=value` prefixes, wrappers such as `env`, `sudo`, `timeout` and `xargs`, a subshell's parentheses, `case` branches, redirections, and a string that a shell, `eval` or `env -S` runs. It's a guardrail, not a sandbox. Quoted or built command words, command substitution, raw network egress, and the exotic forms in `ACCEPTED_GAPS` (`test/flow/smoke-child-guard.mjs`) aren't caught.
- **Parent rules, in every session.** `delegate_task` must carry an explicit `runtimeMode` that isn't `inherit`, `full-access` required and reserved for local Antigravity accounts (the selected `providerInstanceId` must have `driver: "antigravity"` in `~/.t3/userdata/settings.json`, with no other environment named), `role: "general"`, and `<flow-child>` alone on line 1. `acp-mcp-call delegate_task` or `acp-mcp-call pull_request_merge` in a shell, and on Antigravity a `call_mcp_tool` whose arguments name either tool, are denied, because they'd carry the call past those rules. The one `call_mcp_tool` exemption is a call whose server key (`ServerName`, `server` or `serverName`) holds a name that isn't T3's.
- **Merge target.** A `pull_request_merge` call's `repository`, a `gh pr merge` `-R` or `--repo` value, a literal `GH_REPO=<value>` prefix on that command (`env GH_REPO=...` included), and a pull request URL that is `gh pr merge`'s selector must name the origin of the session's directory. A URL in `--body` or another option's value names nothing, and a `GH_REPO` the environment already holds isn't read. A merge that names another repository is denied whether or not this one is managed, because `.flow/managed` can only be read from the target's own checkout.

## Antigravity (agy) hook facts

Measured on T3's bundled agy `cli-1.5.13` (2026-12-02, `test/flow/fixtures/cp0/agy-pretooluse-cases.json`):

- PreToolUse must print an explicit `{"decision":"allow"}` or `{"decision":"deny","reason":"..."}`. Printing `{}` denies the call with an empty reason.
- A crash, non-zero exit, timeout, or malformed stdout blocks the call (fail-closed).
- `ask` runs without prompting under `full-access`, and under `approval-required` no prompt appeared either. Publication commands that Claude asks about are therefore denied on agy.
- agy runs a plugin's hooks with `process.cwd()` set to the directory holding `hooks.json`. `agy-guard.mjs` reads the repository directory from the hook payload's `cwd` (falling back to `workspacePaths[0]`).
- `hooks/claude.json` and `claude/agents/` live off agy's scan paths because `agy plugin validate --strict` rejects Claude's comma-string `tools:` frontmatter and warns on `hooks/hooks.json`.

## Codex hook trust (`codex-trust.mjs`)

Codex skips any hook it does not trust without warning, and it untrusts every flow hook whenever any file in the installed plugin changes (reinstall or cache edit). Run this with the user present after every install or reinstall of `flow@jakub` on Codex.

The script reads and writes one Codex install, the one the shell it runs in sees: `CODEX_HOME` picks the home (`~/.codex` when unset), and the binary is the first `codex` on `PATH`. The listing's `codexHome` and `configFile` fields name what it checked. A T3 Codex instance with its own home or binary is a separate install with its own `config.toml`, so list and write with that instance's `CODEX_HOME` set and its `codex` first on `PATH`.

The script runs from any copy of flow: the checkout, the copy Codex installed, or the Antigravity install under `~/.local/share/flow/agy/`.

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
- `HOOKS_CHANGED`: a plugin file or hook isn't what the user approved. The message says which case you hit. Before the write, the digest didn't match `--expect` and nothing was written. After the write, the files changed while it ran, so `config.toml` may already hold trust for the list the user approved and not for what's installed now. Either way, list again and show the user.
- `HOOKS_MISMATCH`: the installed Codex copy does not match this script's `hooks/codex.json`, or the tree contains a symlink or unreadable entry. Reinstall so hosts match. From the Antigravity install, which names no marketplace, it also means Codex has `flow` installed from two marketplaces with the same hooks file. Run the copy Codex installed instead.
- `CONFIG_CHANGED`: `config.toml` changed during the write. Re-run.
- `HOOKS_UNTRUSTED`: the fresh Codex verification still read an untrusted hook.

Never run `codex-trust.mjs` from a hook or session startup.

## Custom models in T3

`delegate_task` accepts only models and options advertised by `orchestrator_capabilities`. To add a model T3 does not list by default (such as `claude-mythos-5-2`), append `{slug, name, capabilities: {optionDescriptors: [...]}}` to `providerInstances.<instance>.config.customModels` in `~/.t3/userdata/settings.json`. Never write `capabilities: null`; T3 disables the provider instance until fixed.
