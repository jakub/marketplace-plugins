# Audit a repository or workspace

Report what needs attention. Leave fixes, label changes and cleanup for a separate request. Work from the current repo, or check each repo under the workspace root when invoked there.

Identify the user's GitHub owner from the origin of the `jakub` marketplace (`.claude-plugin/marketplace.json`). Give other owners' repos one line each. Skip tracker and repository operations there or when ownership is unclear.

## Instructions and decisions

- Check that `CLAUDE.md` points to `AGENTS.md` and that essential instructions reach a fresh worktree. Flag conflicting copies or guidance hidden in `CLAUDE.local.md`.
- Follow links to domain files and ADRs. Check `## Contexts` against local `context.md` files in both directions. A single-context repo can omit the section. Flag duplicate maps and inconsistent casing.
- Sample definitions against actual usage. Look for missing terms, obsolete claims and numbered decisions that contradict each other without a supersession note. Recommend local docs only where distinct vocabulary or constraints warrant them.

## Tracker and repository

Run `node <plugin-root>/scripts/lint-actions.mjs survey <repo>` once per owned repo. This refreshes and prunes local remote-tracking refs. Skip it if the task forbids local writes. Report failed reads as gaps.

- Compare `labels` and `issues` with [the label contract](label-contract.md). Check every ready issue's body. Flag missing or conflicting lifecycle labels and potentially abandoned claims. Leave tags alone.
- Flag a clean worktree unchanged for four days if its PR merged or closed. Also flag local branches whose PR merged or closed. An ancestry check alone misses squash merges.
- Report remote cleanup candidates only when `remoteBranches` gives a `dead` reason. A closed or merged PR must match that exact tip. Check for tracking branches and open PRs using the branch as head or base. Summarize other branches with a count and at most ten names.
- Flag known flakes with `runsSeen: 0` for investigation and test databases with no live worktree.

If asked to clean up, use the corresponding `lint-actions.mjs` verb so it rechecks the candidate. Preserve `main`, `master` and `flow-evidence`.

## Marketplace installs

Compare each active install with the intended committed revision. Record any reported source SHA separately. A matching version can hide a stale cache.

- **Claude Code** records `installPath` and `gitCommitSha` in `~/.claude/plugins/installed_plugins.json`.
- **Codex** caches Flow under `~/.codex/plugins/cache/jakub/flow/<version>`. Check each active home with [the trust listing](../delegate/reference.md#codex-hook-trust). Report disabled or untrusted hooks separately from a failed listing.
- **Antigravity** reads `~/.gemini/config/plugins.json`. Check every T3 account under `~/.t3/userdata/providers/antigravity/*/config/` too. Follow symlinks and flag missing configs or Flow entries. Resolve the registered directory to its `flow/` subdirectory.

From the marketplace checkout, extract the expected files once and compare every install. Exclude only verified host bookkeeping.

```sh
tmp=$(mktemp -d)
git archive <sha> plugins/flow | tar -x -C "$tmp"
diff -ru "$tmp/plugins/flow" <installed-dir>
```

Remove the temporary directory after comparing. Report any differing bytes, missing installs or source mismatch. Flag dated host and benchmark claims older than a quarter for verification. In a development checkout run `node scripts/smoke-all.mjs`.

## Report

Lead with risks to active runs, then stale instructions and cleanup candidates. Give a path or issue number, observed state, consequence and proposed fix. Summarize clean areas briefly. Distinguish exhaustive checks, samples and anything you couldn't verify.
