---
name: flow
description: Set up Flow, audit a workspace, reconcile labels or explain the charter. Use for flow setup, drift, labels, charter or questions about the PR workflow.
---

# flow

For a change, use `prep` to agree on the spec, `issue` to open a reviewed PR, `babysit` to handle feedback and `land` to merge. Use `chain` for dependent issues and `delegate` to bring in another model family.

## Repository tasks

- `setup` prepares the current repository and its GitHub labels. Follow the steps below.
- [drift](drift-audit.md) reports problems in the current project or, from a workspace root such as `~/code`, across projects.
- [labels](label-contract.md) reconciles labels and checks each `ready-for-agent` issue. This can change GitHub state.
- `charter` shows the instructions and principle index for this host. Run `node <plugin-root>/hooks/scripts/inject-charter.mjs session <claude|codex|antigravity> </dev/null`.

## Setup

Leave existing files alone when they meet the contract. If they differ, preserve project-specific instructions. Host installation and [Codex hook trust](../delegate/reference.md#codex-hook-trust) are separate.

1. Check that you're in a git repository with an origin and `gh` is signed in.
2. Start the root `AGENTS.md` from [the repo template](templates/repo-agents.md). Aim for about 40 lines. Link `CLAUDE.md` to it with `ln -s AGENTS.md CLAUDE.md`. If a separate file already exists, reconcile the two before linking.
3. Propose [domain notes](templates/crate-agents.md) only for modules with their own vocabulary or constraints. Give each its own `AGENTS.md` and `CLAUDE.md` symlink. List local glossaries under `## Contexts` at the root.
4. Create `docs/adr/0000-template.md` for design decisions.
5. Reconcile [labels](label-contract.md#reconciling-labels).
6. Create `.github/known-flakes.txt` if missing. Start empty. The gate reads the base branch's list of accepted failures, one check name or `check-name:test_name` per line.
7. **Merge enforcement.** Only the user can create `.flow/managed`. The guard protects the marker so an agent can't opt itself out. If it's missing, give the user these commands.
   ```sh
   mkdir -p .flow && echo "This file opts the repository into flow's merge guard." > .flow/managed
   git add .flow/managed && git commit -m "chore: opt into flow's merge guard" -- .flow/managed
   ```
   Once committed, the marker blocks raw merges on all three hosts and directs agents to `scripts/land-merge.mjs`. The user decides when to push.
8. Report changes, uncommitted paths and outstanding decisions. Only report enforcement as active if `git ls-tree --name-only HEAD -- .flow/managed` prints the path.

## The doc stack

Keep shared working rules in the charter and host instructions. Put repo commands and constraints in `AGENTS.md`. Codex reads that file and Claude follows the symlink. A fresh worktree won't see instructions left in `CLAUDE.local.md`.

Use lowercase `context.md` for shared terms and `crates/<x>/context.md` for local terms. Link each local glossary from `## Contexts` instead of maintaining a separate `context-map.md`. Keep numbered decisions in `docs/adr/`.
