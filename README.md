# marketplace-plugins

Jakub's personal plugin marketplace for Claude Code, Codex, and Antigravity (agy).

```bash
claude plugin marketplace add jakub/marketplace-plugins
claude plugin install flow@jakub

codex plugin marketplace add jakub/marketplace-plugins
codex plugin add flow@jakub
node ~/.codex/plugins/cache/jakub/flow/<version>/scripts/codex-trust.mjs

# Antigravity (agy): install from a committed ref of this checkout
node plugins/flow/scripts/install-agy.mjs --ref <sha>
# T3 launches its agy with --gemini-dir set to a private home, which reads its own plugins.json.
# Find that file with `ls ~/.t3/userdata/providers/antigravity/*/config/` and install there too.
node plugins/flow/scripts/install-agy.mjs --ref <sha> --plugins-json ~/.t3/userdata/providers/antigravity/<hash>/config/plugins.json
# A link at that path to ~/.gemini/config/plugins.json works in place of the second install.
```

Claude Code and Codex use the relative paths in `.claude-plugin/marketplace.json`. Antigravity's marketplace validator expects URL sources. For local installs, check each native plugin directory directly.

```bash
for manifest in plugins/*/.antigravity-plugin/plugin.json; do
  agy plugin validate --strict "${manifest%/.antigravity-plugin/plugin.json}" || exit 1
done
```

The installer above pins Flow to a commit. For the writing, plans and journey skills, add the absolute path to this checkout's `plugins` directory as an entry in `~/.gemini/config/plugins.json` with `"include_only": ["writing", "plans", "journey"]`. That filter keeps the checkout's copy of Flow from loading alongside the pinned one. Each T3 Antigravity account has its own config directory. Link its `plugins.json` to the shared file if the account should use the same set.

## Plugins

| Plugin | Install | What it is |
|---|---|---|
| **flow** | `flow@jakub` | Plan a change with `prep`, open a reviewed PR with `issue`, handle feedback with `babysit` and merge with `land`. |
| **grill** | `grill@jakub` | Used by `prep` to hammer out the issue design. Vendored from [Matt Pocock's skills](https://github.com/mattpocock/skills) (MIT). |
| **writing** | `writing@jakub` | [Technical writing](plugins/writing/skills/technical-writing/SKILL.md) for issues, PRs, review replies, docs, and decisions. Inspired by [Lauren Tan's pstack](https://github.com/cursor/plugins/tree/main/pstack). |
| **council** | `council@jakub` | Say "council" for one member each from OpenAI, Anthropic and Google, or "Full Council" for two each. Ask for a review, a [hillclimb panel](plugins/council/skills/council/judging.md), competing designs with cross-critique or independent working prototypes. [Prototype](plugins/council/skills/prototype/SKILL.md) adds a second round for each author. Pip announces the assignments and results in chat. Vendored from [Theo Browne's tstack](https://github.com/t3dotgg/tstack) (MIT). |
| **gripe** | `gripe@jakub` | A circular filing cabinet for the agents. If they hit friction during a task, repeat errors, or are just unhappy about something, they're encouraged to file a gripe, or where possible, a Claude or Codex hook does it for them. |
| **journey** | `journey@jakub` | [Journey](plugins/journey/skills/journey/SKILL.md) turns a development session into an original interactive portfolio story and gives you a prompt for each proposed improvement. |
| **plans** | `plans@jakub` | Three skills for HTML output. <br><br>`show` picks where a visual goes: a Sketch in chat, an Inline render in the T3 thread, or a published Document.<br><br>`doc` writes explainer pages, such as plans, reviews and reports, in the Field guide style, with illustrated examples, short animations and optional questions that return one markdown response, then builds and browser-checks them.<br><br>`publish` drives the [`plans`](https://github.com/jakub/plans) CLI to publish  artifacts on a self-hosted `plansd` server, under one delivery policy.<br><br>`publish` needs the `plans` CLI (`go install github.com/jakub/plans/cmd/plans@latest`), an API URL and token you configure yourself (there is no default server), and Node for `doc`, plus Chromium for its browser checks. |

## prototype

Use `$prototype` in Codex or `/council:prototype` in Claude Code. Ask for the outcome and leave the design open.

> $prototype Build a daily intelligence briefing from these feeds. I have five minutes to catch up. Make it easy to check a story against its sources.

In T3 Code you can also supply existing thread links and ask, “These were blind builds. Let everyone finish, then have each author try the other originals and build a separate second edition.”

The default three authors leave six working versions to compare. Each decides what to borrow and explains what they passed over. Ask `council` for one round if you only want independent builds. Ask separately for a vote if you want fresh judges to pick a winner.

## journey

Use `/journey` after a session, or point it at a particular piece of work. Claude Code namespaces plugin skills as `/journey:journey`. In Codex, use `$journey`. Try “Tell the story of how we went from losing nineteen writes to finding the one that still went missing.” Journey checks the evidence and builds a standalone HTML feature around the decisions you and the agents made. Each story gets its own art direction, independent of Plans.

Near the end, Journey looks for friction worth fixing. It checks related Gripe reports when available, looks for existing checks and gives you a prompt for each fix you could hand to a fresh agent. You choose which to run and whether to share the story. Neither Gripe nor Plans is required.

Inspired by [Matt Pocock’s retro](https://github.com/mattpocock/skills/tree/main/skills/engineering/retro) and Lauren Tan’s [reflect](https://github.com/cursor/plugins/tree/main/pstack/skills/reflect) and [ketchup-video](https://github.com/cursor/plugins/tree/main/pstack/skills/ketchup-video) in pstack.

## writing

Ask for an issue, a PR description, a review reply, documentation, or a decision record. The agent can pick up `writing:technical-writing` automatically. It reads the guide for that reader and leaves everyday chat alone.

The guides follow one change through four questions. [What broke for the second account?](plugins/writing/skills/technical-writing/guides/issues.md) [What should I check before merging?](plugins/writing/skills/technical-writing/guides/pull-requests.md) [How do I use that account?](plugins/writing/skills/technical-writing/guides/documentation.md) [Why do we trust the registry?](plugins/writing/skills/technical-writing/guides/decisions.md)

Writing works on its own. When installed alongside Flow, it helps `prep` draft issues and decisions, `issue` explain a PR, and `babysit` answer review comments. Flow owns the required fields, evidence, and permission to publish. Without writing, those stages draft the text themselves.

## flow

Flow keeps the four PR stages across Claude Code, Codex and Antigravity. You decide what to build and when it can merge. The agent decides how to investigate, implement and prove it.

### What the agent sees

The [charter](plugins/flow/charter/charter.md) gives the lead agent its authority and a few starting model picks. Everyone gets the working rules and one sentence from each [principle](plugins/flow/principles/). Each sentence stands on its own. Open the file when the example would help. The startup hook builds that list from the headings, so a new principle needs one file.

Suppose a user closes a tab while a confirmation is open. The next tab slides into the same spot. [Revalidate before acting](plugins/flow/principles/revalidate-before-acting.md) asks what the user actually approved. A writer can bind the confirmation to a file and revision. A reviewer can change the tabs before clicking and check which file changed. The same question applies to a worker whose lease expired during a write.

Any of Astra 6.3, Neon, Opus and Fable can lead. The lead chooses who writes each change, including itself. Choose for quality first, speed second, cost last. The [charter’s model guide](plugins/flow/charter/charter.md#models) gives starting points for everyday work, hard calls and tightly scoped tasks. Independent review crosses families with the writer. The [benchmark notes](plugins/flow/skills/rank-models/reference.md) explain the picks. Credit to @Theo for the idea.

### Cross-family delegation in T3 Code

Inside T3 Code, Claude Code, Codex, and Antigravity (Gemini) orchestrators can each spawn children from any other model family through T3's `delegate_task`.

- Every delegated child gets the Seat Contract (through `T3CODE_THREAD_ID` at `SessionStart` on Claude and Antigravity, and through a `<flow-child>` marker on line 1 at `UserPromptSubmit` on Codex).
- Flow's child guard (`hooks/scripts/child-guard.mjs` on Claude and Codex, `hooks/scripts/agy-guard.mjs` on Antigravity) holds delegated children to read-only T3/Context7 MCP tools and blocks spawns, human questions, `git push`, `gh` writes, and model CLIs.
- Flow's parent guard requires `<flow-child>` on line 1, `role: "general"`, and an explicit `runtimeMode` (`auto` for Claude and Codex, `full-access` for every registered local Antigravity account, never `inherit`) on every `delegate_task` call.
- Code reviews run in a detached worktree. [The checker](plugins/flow/scripts/review-check.mjs) validates the pinned range, reported coverage and [finding format](plugins/flow/skills/delegate/review.md). The reviewer names the promise, the caller and sequence that break it, the consequence and the evidence. The lead checks the claim independently.

Outside T3 Code, Claude Code and Codex keep the charter, the guards, native same-family seats, and every executor; stages that require cross-family review stop before claiming and say to run in T3.

### The stages

[`prep`](plugins/flow/skills/prep/SKILL.md) turns an idea or existing issue into a `ready-for-agent` spec. It records design decisions and names the evidence for each acceptance criterion.

When a target looks like a guess, prep asks [what sets the ceiling](plugins/flow/principles/question-the-ceiling.md). A trace can tell you whether shaving a second off a five-second page load leaves most of the improvement on the table. Inspired by [Felix Rieseberg's essay](https://felixrieseberg.com/how-to-be-more-ambitious-a-tutorial-for-humans-with-models/).

[`issue`](plugins/flow/skills/issue/SKILL.md) claims the issue, implements the change and opens a PR. Each changed file gets an independent review from a different model family than its writer. The PR pairs each criterion with a repeatable check and a link to the result.

The first complete implementation also gets a [spec conformance review](plugins/flow/skills/delegate/conformance.md). A reviewer starts from the original issue and agreed decisions to find missing behavior, shortcuts and tests that could pass with the feature broken. Flow checks that every original checklist item gets exactly one verdict. The lead verifies which decisions apply and resolves gaps alongside code review findings.

[`babysit`](plugins/flow/skills/babysit/SKILL.md) watches the pushed PR through external review and CI. A finished `issue` hands off here automatically. Gather all available feedback before editing. Group reports by cause, answer each thread and reopen a decision only when the evidence changes. Early reviews, `issue` and `babysit` share one count of fix batches. After every three batches, if another fix is needed, get an independent review of the approach. Continue within scope with a concrete plan. Ask the user if the same problem survives that plan, the way forward is unclear or a decision belongs to them. A clean first pass is enough at ordinary risk.

[`land`](plugins/flow/skills/land/SKILL.md) merges a PR on direct request or as part of a confirmed [chain](plugins/flow/skills/chain/SKILL.md). One batch confirmation authorizes GitHub writes for the named issues, including public issue journals, branch pushes, PRs, review fixes and evidence. A chain lands all its clean PRs by default, including the last one. Use `land: none` for manual merges or list just the issues to land automatically. One command checks the live PR and squash-merges the pinned change. Flow then checks linked issues, retires the worktree and flags any dependent PRs. You decide whether to file follow-up drafts. Chain workers report them at the end.

In Claude Code, invoke a stage by name, for example `/flow:prep 42`. On any host you can ask in plain language.

---

Two supporting skills sit outside the pipeline:

- [`hillclimb`](plugins/flow/skills/hillclimb/SKILL.md) agrees a workload, benchmark, target and constraints with you. It tries independent hypotheses in parallel and measures them one at a time. It keeps every attempt on a local branch, rejected ones included, and delivers a reviewed local branch. Pushing or opening a PR needs your go-ahead.
- [`rank-models`](plugins/flow/skills/rank-models/SKILL.md) checks the benchmarks and refreshes the charter’s model guide.

| Path | What's there |
|---|---|
| `plugins/flow/charter/charter.md` | The engineering charter and role split. |
| `plugins/flow/principles/` | One decision per heading, with examples in the file. |
| `plugins/flow/skills/{prep,issue,babysit,land}/` | One `SKILL.md` per stage, and the invocation on all hosts. |
| `plugins/flow/skills/chain/` | `chain`, which runs several issues through the stages in T3 Code: independent ones at once, and each dependent after its parents land. |
| `plugins/flow/claude/agents/` | Claude-only native seats: `implementer` (writes, cannot spawn) and `reader` (reads and runs commands, no edit tools). The orchestrator picks the model at spawn. |
| `plugins/flow/scripts/` | The executors (`issue-claim`, `land-merge`, `lint-actions`, `codex-trust`, `install-agy`, `evidence-push`) and helpers (`review-check`, `chain-ledger`, `markup`, `tree-snapshot`). |
| `plugins/flow/hooks/`, `plugins/flow/hooks.json` | Charter injection, plus the no-backlog, git, publication, merge, protected-file, child, and parent guards across Claude (`hooks/claude.json`), Codex (`hooks/codex.json`), and Antigravity (root `hooks.json`). |
| `plugins/flow/skills/flow/` | The `flow` skill's `setup`, `drift`, `labels` and `charter` subcommands, the label contract, and the repository templates. |
| `plugins/flow/skills/delegate/` | T3 delegation, [pinned reviews](plugins/flow/skills/delegate/review.md), guard diagnostics and Codex hook trust. |

flow works best when the global `~/.claude/CLAUDE.md` carries only persona and interaction preferences, and all engineering doctrine arrives through the charter. 

One suggestion however: leave some guidance so a session notices a missing charter instead of improvising one.

> If no `<flow-charter>` block is in context, the plugin is missing or broken. Tell the user.

## gripe

Agents hit the same friction over and over and forget all of it when the session ends. Memory doesn't catch it either - it keeps facts, and nobody files a fact about the tool that ate five minutes.

**gripe** is a complaint box for that. One SQLite file on this machine, agents write to it, and every so often I get a model to read the pile and tell me what it means.

The one rule is that filing has to be free. `gripe add` never exits non-zero and never prompts, so an agent can complain mid-task without putting anything at risk. The price is silent failures go unnoticed, which is why `gripe doctor` exists.

Gripes are stored in `$XDG_STATE_HOME/gripe/gripe.db`, falling back to `~/.local/state/gripe/gripe.db` if unset.

On every run, the `gripe` on PATH globs `~/.claude/plugins/cache/jakub/gripe/*/bin/gripe` and `${CODEX_HOME:-~/.codex}/plugins/cache/jakub/gripe/*/bin/gripe`, skips a version Claude Code has orphaned, ranks the rest by the version in the directory name, and runs the newest. A machine with gripe installed on both hosts still has one CLI and one log.  `GRIPE_HOME` overrides that for development work.

Gripes arrive in two ways:

1. Hooks. On both hosts, gripe is advertised at session and subagent start. For Claude, a turn that fails outright is filed directly, and a repeated tool failure gets a nudge.
2. Self-reported gripes, filed by the agent because it wanted to. The agent is encouraged to file gripes for basically anything it finds irritating.

There's no clustering, no tags and no severity field. A model understands and groups these better than any code would, and realistically I'm never reading these anyway. Just pipe that shit straight into an LLM and ask it what to do.

The `/gripe` skill is unneeded day-to-day, but tells the agent how to read the database.

| Path | What's there |
|---|---|
| `plugins/gripe/bin/gripe` | The CLI. `add`, `dump`, `seen`, `search`, and `doctor` all live here. |
| `plugins/gripe/bin/shim.mjs` | The resolver. A copy of it sits on PATH at `~/.local/bin/gripe`, picks the newest live install of this plugin in either plugin cache at exec time, and hands off to that install's `bin/gripe`, so reinstalls and version bumps don't strand it. |
| `plugins/gripe/hooks/` | Claude and Codex registrations plus thin adapters for advertisements, observations, and nudges. |
| `plugins/gripe/skills/gripe/` | How to read the gripe database. For doing analysis, not for normal work. |
