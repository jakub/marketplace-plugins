---
name: flow
description: Set a project up for flow, audit it for drift, reconcile its labels, or answer a "how do we work" question the charter doesn't settle. Use when the user says "flow setup", "flow drift", "flow labels" or "flow charter", or asks how the prep → issue → land pipeline works.
---

# flow

The charter gives everyone the shared rules and a one-line index of principles. Read a linked example when its question matches the work. The stage skills (`prep`, `issue`, `babysit`, `land`) carry their own steps, `chain` runs several issues through them, and `delegate` covers running other models. This one covers everything around them: setting a repository up, the doc stack, the labels and drift audits. Each hook documents itself in its script header under `hooks/scripts/`.

## Subcommands

- **`setup`**: set up the current repository for flow. Follow "Setup" below.
- **`drift`**: audit this project, or the whole workspace if you run it from `~/code`, with `drift-audit.md`.
- **`labels`**: reconcile the repo's labels and check its `ready-for-agent` issues, as `label-contract.md` says.
- **`charter`**: show the injected charter including its principle index. Run `node <plugin-root>/hooks/scripts/inject-charter.mjs session <claude|codex|antigravity> </dev/null` with the current host and plugin root.

Also here: `templates/` holds the seed files for setup.

## Setup

Setup changes the current repository and its GitHub labels. It installs nothing on the machine: Codex hook trust (`scripts/codex-trust.mjs`) and the Antigravity install (`scripts/install-agy.mjs`) are host setup, covered in `delegate`'s `reference.md` and `AGENTS.md`. Every step is idempotent. Skip what already exists and conforms, and report what you created.

1. **Preconditions.** A git repo (stop if not), `gh` signed in, and an origin remote.
2. **Repo `AGENTS.md`.** Create it from `templates/repo-agents.md`, then `ln -s AGENTS.md CLAUDE.md`. Keep it around 40 lines, pointing at `context.md` and `docs/adr/` instead of copying them. Its `## Contexts` section is the context map.
3. **Domain docs.** A judgment call: propose it, don't apply it everywhere. For each crate or module with real domain depth, create `crates/<x>/AGENTS.md` from `templates/crate-agents.md` with its `CLAUDE.md` symlink, plus a `context.md` slice if the vocabulary is local. Each slice gets a line in the root `## Contexts`.
4. **ADRs.** Create `docs/adr/` with a `0000-template.md`.
5. **Labels.** Run the `labels` subcommand.
6. **Known flakes.** Create an empty `.github/known-flakes.txt`. The merge gate reads it from the base branch, never from the PR: one entry per line, a bare check name or `check-name:test_name`, naming what the repo merges through on purpose.
7. **Merge enforcement.** `.flow/managed` is the user's file to create. On every host, flow's protected-file guard denies a tool call that writes it, because a session that could write the marker could also remove it and opt the repository out. Give the user this to run:
   ```sh
   mkdir -p .flow && echo "This file opts the repository into flow's merge guard." > .flow/managed
   git add .flow/managed && git commit -m "chore: opt into flow's merge guard" -- .flow/managed
   ```
   Once it's committed, every host's guards deny a raw pull request merge (both shell commands and `pull_request_merge`) and name `scripts/land-merge.mjs`. The guards read the file from the commit at `HEAD`, so an uncommitted file enrolls nothing. Pushing that commit is the user's call.
8. **Report** a checklist: what you created, what already conformed, and what needs the user's call. Name every file that is still uncommitted. Report merge enforcement as on only when `git ls-tree --name-only HEAD -- .flow/managed` prints the path. Otherwise report it as pending until `.flow/managed` is committed.

## The doc stack

Three layers, each answering one question:

| Layer | File | Answers |
|---|---|---|
| operator | the host's global instructions (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`) and the charter | who the user is, how we build |
| repo | `AGENTS.md`, with `CLAUDE.md` symlinked to it | how to work here |
| domain | `crates/<x>/AGENTS.md` with its symlink, and `context.md` slices | crate-local depth |

Codex reads `AGENTS.md` and Claude Code reads `CLAUDE.md`, so the symlink gives both one source. The root `context.md` holds cross-cutting terms, and crate-local terms live next to the code.

Two files we deliberately don't use: `context-map.md`, which is redundant because `AGENTS.md` points at things directly, and `CLAUDE.local.md`, which is gitignored, so a fresh implementer in a worktree never sees it.
