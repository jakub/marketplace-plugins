# marketplace-plugins - how to work in this repo

This is jakub's plugin marketplace for Claude Code, Codex, and Antigravity (agy); README.md is the user-facing tour. The repo root holds the marketplace manifest at `.claude-plugin/marketplace.json` (marketplace name `jakub`); everything else is a self-contained plugin under `plugins/`. Install strings are `<plugin>@jakub`. `CLAUDE.md` is a symlink to this file.

This file carries what you need before you open a file: the traps and the contracts between files. Why a mechanism works the way it does lives in that file's own header. When something here starts explaining a mechanism, move it into the header and leave a pointer.

## Before a push

Run `node scripts/smoke-all.mjs` from the repo root. It runs every `test/*/smoke-*.mjs`, gripe's collision test (`test/gripe/collision-test.mjs`) and the manifest smoke in parallel with bounded concurrency (pass one or more substrings to filter, or `-j N` to set concurrency). There is no CI, so this is the whole check. Nothing is built: there is no bundle, no lockfile and no npm dependency, and an edit takes effect at the next session or server start. A green run grants no permission to bump a version or publish. `test/flow/smoke-markup.mjs` skips its render cases unless Playwright resolves, because `scripts/markup.mjs` borrows the target repo's Playwright rather than adding a dependency here. Set `FLOW_MARKUP_PLAYWRIGHT` to any install's `package.json` before a push that touches markup, and check its summary line says the render cases ran.

## Versions

Each plugin has one version, written in up to four places that must agree: `plugins/<name>/.claude-plugin/plugin.json`, its entry in the marketplace manifest, `plugins/<name>/.codex-plugin/plugin.json` when present, and `plugins/<name>/.antigravity-plugin/plugin.json` when present. When the human asks to bump a version, use `node scripts/bump-version.mjs <plugin> <version>` to update all of them in lockstep. The marketplace entry is the number that matters, because plugin managers name the cache directory after it. The description is mirrored across the same files. A Codex manifest exists only to point at `hooks` or `mcpServers`. Grill and writing ship skills alone and have none, because Codex finds `skills/*/SKILL.md` by itself. `scripts/smoke-plugin-manifests.mjs` checks all of it, plus plugin hygiene (no test/fixture files or >512 KB blobs inside `plugins/`).

## Testing an installed change

Installs pull from a committed ref, never from this working tree. To test a change, commit and push, then reinstall on each host:

- **Claude Code:** `claude plugin uninstall flow@jakub && claude plugin install flow@jakub`.
- **Codex:** run `codex plugin marketplace upgrade` first (`codex plugin add` resolves from a cached marketplace snapshot, so without the refresh it reinstalls the old version and says so only in the cache path it prints), then `codex plugin remove flow@jakub && codex plugin add flow@jakub`. Because Codex untrusts every hook whenever any plugin file changes, run `node plugins/flow/scripts/codex-trust.mjs`, show the list and digest, and approve with `node plugins/flow/scripts/codex-trust.mjs --write --expect <digest>`.
- **Antigravity (agy):** `node plugins/flow/scripts/install-agy.mjs --ref <sha>`. It archives `plugins/flow` at `<sha>` into `~/.local/share/flow/agy/<version>-<sha12>/flow/` and registers that version directory in `~/.gemini/config/plugins.json`. T3 launches its agy with `--gemini-dir` pointing at a private home, `~/.t3/userdata/providers/antigravity/<hash>`, which reads its own `plugins.json`, so install there too. `ls ~/.t3/userdata/providers/antigravity/*/config/` finds the file. Run the installer again with `--plugins-json ~/.t3/userdata/providers/antigravity/<hash>/config/plugins.json`, or keep a link at that path to `~/.gemini/config/plugins.json`. The installer writes through a link, a dangling one included.

A hook script runs without a reinstall: `echo '<json>' | node plugins/flow/hooks/scripts/no-backlog-guard.mjs`. Desktop and claude.ai bridge sessions load plugins from service-pushed snapshots with hooks stripped, so a bridge session never sees the charter or the guards. Don't debug "the hook didn't fire" from one.

One file leaves the plugin cache for `~/.local/bin`: `plugins/gripe/bin/shim.mjs` is copied only when the installed copy is missing or its `// gripe-shim-epoch: <n>` line is lower. A byte change without an epoch bump never reaches an installed shim. Bump the epoch when shim behavior changes, never per release.

Adding a plugin: `plugins/<name>/` with a `.claude-plugin/plugin.json`, plus an entry in the manifest's `plugins` array with `"source": "./plugins/<name>"`. Plugins don't reach into each other's files. Flow's prep stage uses `grill-with-docs` when it is installed and grills inline otherwise, and that one-way, soft dependency is the model.

## Voice

Every skill, the charter and the agent files are written the way tstack writes them: one engineer talking to a capable colleague who just walked in. These rules come from reading all nine tstack skills (t3dotgg/tstack at 7de017b).

1. **Open with the situation, not the mechanism.** The first paragraph says why this exists and what the user wants. "If the user triggered this, they aren't watching." Mechanism lives in the script header that implements it.
2. **The description is the trigger.** Say what it does in one clause and when to use it in another. Gate a stage with one plain clause ("Use only when the user asks to land a specific PR"), not a paragraph of MUST.
3. **Talk to "you".** Use contractions. Say "the user". A short aside is fine when it carries a fact ("Review bots are useful, even when they're wrong").
4. **Rule, then the reason, in the same breath.** "Never run two watchers on one PR. Every watcher on a GitHub account shares one rate limit." No reason, no rule.
5. **Route hosts inline, T3 first.** Where hosts differ, write one bullet each: **In T3 Code**, **In Claude Code**, **In Codex**. Where they don't, say it once. Name tools bare (`delegate_task`, `watch_pull_request`), and give the prefix once per skill if it matters.
6. **Show judgment with BAD and GOOD.** When the point is taste (a criterion, a reply, a PR title), show one ❌ and one ✅ instead of describing them.
7. **Be exact where it matters.** Exit codes, flags, JSON fields, command lines and numbers stay exact. Everything else stays short.
8. **Call other skills by name.** "Hand it to `babysit`." A skill never restates another skill's steps.
9. **Fight scope.** Say so where review loops can grow the work: fix the case that happened, decline the rest with a reason.
10. **Reference material leaves the skill.** Error catalogs, protocol fields and version notes go in a `reference.md` next to the skill, read on demand.

## flow

The charter in `charter/charter.md` has one marker line. The orchestrator gets the whole charter, seats get the shared rules below the marker. `hooks/scripts/inject-charter.mjs` expands `{{principles}}` before the split. Claude and Antigravity deliver the shared rules alone to T3 delegated sessions. Codex receives the whole charter at SessionStart, then sets the orchestrator instructions aside when the prompt hook identifies a child. Claude and Codex also deliver the shared rules at SubagentStart. Antigravity has no such hook.

Keep the **expanded charter under 9,500 characters**. `smoke-charter.mjs` checks it and the injector refuses payloads above 9,800 to avoid Claude's 2KB preview. Keep model picks in `## Models` and benchmark data in `skills/rank-models/reference.md`. Follow `rank-models` when changing them.

Use the charter for authority and rules that always apply. Put reusable engineering judgment in `principles/<slug>.md`. Start with a single `# ` heading that helps an agent decide what to do even if it reads nothing else. Give a concrete example below it. Keep stage procedures in the stage that owns them. Avoid repeating an instruction across these files.

Each stage (`skills/prep/`, `skills/issue/`, `skills/babysit/`, `skills/land/`) is one `SKILL.md` whose body names no model. Where the hosts differ, one bullet each says **In T3 Code**, **In Claude Code** and **In Codex**, T3 first, and where they don't, the body says it once. There is no per-host section. Stages are model-invocable on all hosts and gated by the description's "Use only when" clause, so a `SKILL.md` sets no `disable-model-invocation` and its `agents/openai.yaml` carries display metadata and a `default_prompt` only. **No command alias may share a stage's name**: Claude Code resolves commands and skills in one namespace, so the alias would collide with the skill.

`hooks/claude.json` and `claude/agents/` are Claude-only paths declared in `.claude-plugin/plugin.json`. They live off agy's scan paths because `agy plugin validate --strict` rejects Claude's comma-string `tools:` frontmatter and warns on `hooks/hooks.json`. The `tools:` list on an agent definition is load-bearing. `implementer` has no Agent tool, so it cannot spawn. `reader` has no Edit, Write or Agent tool, and no Skill tool either, because whether a skill's `allowed-tools` can widen a seat is untested. Its marked review-instruction block is pinned byte-for-byte to `REVIEW_INSTRUCTION` in `lib/review-contract.mjs` by `smoke-review-check.mjs`.

### Hooks

`lib/hook-policy.mjs` holds the protected-file, publication and merge policy (`mergeToolDenialFor` for T3's `pull_request_merge`), `lib/git-policy.mjs` holds the git and backlog rules, `lib/child-policy.mjs` holds the child and parent guard rules, and `lib/child-index.mjs` holds role detection and Codex's session index. None of them knows hook event names. `hooks/scripts/wire.mjs` holds the answer shapes, and each host has its own adapter:

- **Publication.** Claude's `publish-guard.mjs` asks; Codex's `publish-guard-codex.mjs` and Antigravity's `agy-guard.mjs` deny. Codex reads an unsupported `ask` as a hook failure and runs the command anyway (observed on 0.149.1 and 0.152.0), so never return `preToolAsk` to Codex. On Antigravity (measured on T3's bundled agy `cli-1.5.13`, 2026-12-02, `test/flow/fixtures/cp0/agy-pretooluse-cases.json`), `ask` is not honored under `full-access`, and under `approval-required` no prompt appeared either.
- **Unreadable input.** The Claude adapters fail open on a call they cannot read. `publish-guard-codex.mjs`, `protect-files-codex.mjs`, and `agy-guard.mjs` fail closed.
- **The edit envelope.** Codex edits arrive as `apply_patch` with the whole patch in `tool_input.command`; `protect-files-codex.mjs` checks every target and refuses a patch it cannot enumerate, and a benign `file_path` never vouches for the patch beside it. Antigravity edits arrive as `write_file` or `edit_file` with `Path`. `agy-guard.mjs` also reads `write_to_file`, `replace_file_content` and `multi_replace_file_content` with `TargetFile` or `AbsolutePath`, names agy ships that no live payload has shown yet.
- **Antigravity uses one adapter.** `hooks/scripts/agy-guard.mjs` (registered in root `hooks.json` with matcher `*`) runs all guards in one process, catches every error to deny, always prints an explicit `{"decision":"allow"}` or `{"decision":"deny","reason":...}` (never `{}`, which agy reads as a deny with no reason), and reads the repo directory from the payload's `cwd` (never `process.cwd()`, which agy sets to the directory holding `hooks.json`). See `agy-guard.mjs`'s header for the full spec.

`.flow/managed` is a committed marker that opts a repository into merge enforcement. With it, every host's guards deny raw merge commands in the shell and T3's `pull_request_merge`, naming `scripts/land-merge.mjs`. The tripwire's **one hard requirement is that it never matches the executor's own invocation**, which `smoke-publish-guard.mjs` asserts.

The marker is read from the session's directory, so a merge that names its repository must name that directory's origin. The names read are T3's `repository` argument, a `gh pr merge` `-R` or `--repo` value, a literal `GH_REPO=<value>` prefix on that command, and a pull request URL that is `gh pr merge`'s selector. A URL in `--body` or another option's value names nothing. A merge that names another repository, or any repository from a directory with no readable origin, is denied on every host whether or not the directory is managed, and the reason says to merge from the target's own checkout. `hook-policy.mjs`'s header lists the names it doesn't read.

`hooks/scripts/child-guard.mjs pre <claude|codex>` (and `agy-guard.mjs` on Antigravity) runs the child guard, the parent guard on `delegate_task`, and the merge guard on `pull_request_merge`. `child-guard.mjs prompt codex` binds a Codex child, and no other host has a prompt mode. See `child-guard.mjs`, `lib/child-policy.mjs`, and `lib/child-index.mjs` headers for mechanism. Five contracts bind an edit to it:

- **Append Codex groups, never insert them.** Codex keys a hook's trust by position (`<source>:<event>:<group>:<handler>`) and stores `trusted_hash` (per handler command) and `trusted_content_hash` (whole plugin tree). A group inserted ahead of another moves that one's key and silently untrusts it, so a new group goes at the end of its event's array. `smoke-charter.mjs` holds the existing positions as a literal table. Any change to a command string or installed plugin file untrusts flow's hooks until `codex-trust.mjs --write --expect <digest>` runs again.
- **Answer only in `wire.mjs`'s shapes.** Codex fails open on a `hookSpecificOutput` with a key it does not know, so a misspelled deny is an allow.
- **Keep the fast path cheap.** The catch-all PreToolUse group sees every tool call in every session, so new work goes behind the gate. The gate differs by host, as each smoke asserts:
  - **Claude and Codex.** Outside a child, a call that is neither of T3's two tools, no Bash command that names `acp-mcp-call`, and on Codex no `write_stdin` exits after stdin, one env read (Claude) or one `existsSync` (Codex), and one string test on a Bash command. It loads no policy module, no `node:crypto`, and no `node:child_process` (`smoke-child-guard.mjs`).
  - **Antigravity.** `agy-guard.mjs` is every guard in one process, so a shell, edit or `call_mcp_tool` call loads policy in every session. Outside a child, any other call that is none of T3's guarded tools (`delegate_task`, `pull_request_merge`, `tool_call`) is allowed after stdin and one env read, with no policy module loaded (`smoke-agy.mjs`).
- **An unreadable body exits open on the Claude and Codex catch-all, closed on agy.** A Claude or Antigravity child's role comes from the environment, so its unreadable body is denied. A Codex body that can't be read carries no `session_id`, so nothing ties it to a child and it exits open. Once a Codex call names a bound session, a tool input that can't be read is denied.
- **The shell rules are a guardrail, not a parser.** They catch the plain forms a confused child writes: `git push`, `gh` writes, the model CLIs (also as the package a runner such as `npx` or `pnpm dlx` names, mapped to its bin in `PACKAGE_BINS`), `acp-mcp-call`, and a run of a flow executor that changes something (`lint-actions.mjs survey`, a plain `codex-trust.mjs` listing and `install-agy.mjs --dry-run` only read, and run). They read the command behind `VAR=value` and `VAR+=value` prefixes, the wrappers in `WRAPPERS`, a subshell's parentheses, `case` branches, redirections, and a string a shell, `eval` or `env -S` runs. Quoting, escapes, expansions, `source`, command substitution, runtime-built commands, raw network egress, and four exotic forms (a fd duplication or close inside a command, a `case` arm with no space after its `)` or one before it, `--rcfile` or `--init-file` ahead of `-c`, and an unquoted `-c` word after an option cluster) are not caught. `smoke-child-guard.mjs` asserts each of those stays allowed in `ACCEPTED_GAPS`, so a change to the gap is a deliberate one. Don't grow a shell lexer back.

### Executors

Six mutating executors do the irreversible or contested work, and each one's header is its spec: `scripts/issue-claim.mjs` (tag-push issue claim: **two runs on one issue both see a green re-read, so never replace the tag with an assignment check**), `scripts/land-merge.mjs` (the land gate and only merge: **never split the gate back out of the merge**, because then the merge trusts a verdict a model read), `scripts/lint-actions.mjs` (drift audit's only way to change worktrees, branches, and labels), `scripts/codex-trust.mjs` (content-bound Codex hook trust approval; never run from a hook), `scripts/install-agy.mjs` (archives a committed ref for Antigravity and registers it in a `plugins.json`, `~/.gemini/config/plugins.json` unless `--plugins-json` names another), and `scripts/evidence-push.mjs` (the only writer of `flow-evidence`, plumbing commits and fast-forward only: **never give it a force push**, because PR bodies embed SHA-pinned URLs). Four read/render helpers sit beside them: `scripts/review-check.mjs` (verifies one or more reviewer result files, each naming the `base` and `head` it was written for, against the paths of `git diff --numstat -z --no-renames` and `lib/review-contract.mjs`, telling binary from text by the blob's bytes and never reading stdin), `scripts/chain-ledger.mjs` (read-only chain DAG state from GitHub and origin), `scripts/markup.mjs` (annotated before/after PNGs via target-repo Playwright), and `scripts/tree-snapshot.mjs` (before/after working-tree digests and the HEAD commit around read-only children). All GitHub-talking scripts share `lib/gh-exec.mjs`, `lib/remote-identity.mjs` and `lib/redact.mjs`, and `issue-claim.mjs` uses `lib/git-exclude.mjs`, which adds `/.flow-worktrees/` and `/.flow-scratch/` to `.git/info/exclude`. Don't reintroduce local copies.

Issue worktrees and detached review worktrees live under the canonical checkout's `.flow-worktrees/`, which the claim adds to `.git/info/exclude`. A reviewer's result file lives in its review worktree's `.flow-scratch/`, ignored through the claim's second line, so it stays inside the reviewer's worktree and out of `tree-snapshot.mjs`'s digests.

## gripe

`plugins/gripe/` is first-party. `lib/` holds `store.mjs` (SQLite and migrations), `context.mjs` (repo and session identity), and `gate.mjs` (noise policy and bounded state). The hook scripts under `hooks/scripts/` stay thin, and `bin/gripe` is the CLI. `test/gripe/smoke-shim.mjs` holds the shim's contract. Read it before touching `bin/shim.mjs`.

**Filing must stay free**: `gripe add` always exits 0 and never prompts, and every hook relies on that. Every hook reads its call through `readHookEvent` in `lib/context.mjs`, which validates `session_id` and `agent_id` before either reaches a filename.

Two things not to add until the Codex event stream supports them:

- A Codex repeated-failure nudge. PostToolUse carries no reliable failure status: on 0.149.1, a Bash command that exited 7 supplied `tool_response: ""`.
- A Codex StopFailure lane. A nearby Codex event with a different meaning is not a compatibility layer.

## Writing

`writing:technical-writing` is a first-party skill with on-demand guides. Flow calls it by name when available. Keep required fields, workflow decisions, and publishing authority in Flow so each plugin works on its own. The Claude `implementer` can use Skill for writing. The `reader` has no Skill tool.

## Vendored skills

`plugins/grill/skills/` comes from mattpocock/skills and `plugins/council/skills/` from Theo Browne's tstack, both MIT. **Don't hand-edit a vendored file.** A local change is a patch under the plugin's `patches/`, so a re-sync stays mechanical. Each plugin's `NOTICE` holds the pin, the patches in order with one reason each, and the re-sync steps. Verify a re-sync by applying the chain to a fresh upstream copy and diffing against `skills/`: byte-identical or it is wrong.

Grill carries the three skills that `grill-with-docs` needs. Adding a fourth requires a separate decision.
