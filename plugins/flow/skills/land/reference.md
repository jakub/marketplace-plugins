# land reference

## Gate stop codes

When `land-merge.mjs` exits 1, check each entry in `stops`.

| Stop | Do this |
|---|---|
| `not-open`, `draft` | Abort. |
| `stacked-on-non-default` | Land the parent first or retarget this one. Stop either way. |
| `behind-base` | Rebase onto the default branch in its worktree, push with `--force-with-lease`, wait for CI on the new head, and run again with `--reviewed <original head>`. Rebase conflicts go back to `babysit`. |
| `head-moved` | If the URL or head branch in the detail isn't the PR the user named, stop and ask. Otherwise wait for CI on the new head and run again with `--reviewed <original head>`. |
| `patch-changed`, `patch-unreadable` | Return the PR to `babysit`. Verify a clean cross-family review of the full diff at the new head before using it as the original head in step 1. Check the review record even if `babysit` reports success. |
| `ci-pending` | Wait in slices of at most five minutes and run again. Still pending after about 30 minutes: report it and stop. |
| `ci-failed` | `checks.failed` links each failed run. Read its log (`ci_logs` in T3 Code, `gh run view <run> --attempt <n> --log-failed` elsewhere). If a check under `checks.flakeCandidates` fails only on its listed test, run again with `--accept-flake <check>:<test>` and name it in the report. For an old test that times out, see [Retry a timing failure](#retry-a-timing-failure). Otherwise stop and report the failure. |
| `ci-unknown` | A nameless, stale or unreadable check, or no checks yet. Right after a push, wait once and run again. Otherwise abort and show it. |
| `accept-flake-refused` | The flag named nothing the base branch's `.github/known-flakes.txt` declares for exactly one failed check. Fix the flag or drop it. |
| `threads-unresolved` | Step 3 on each thread in `threads`, then run again. |
| `auto-merge-armed`, `merge-queue` | Someone armed a merge that would land the PR out of sight. Tell the user, and never merge over it. |
| `read-failed`, `head-unreadable`, `gate-moved` | Re-read and run again. The gate reads through GraphQL, so if `gh api rate_limit --jq .resources.graphql` shows `remaining` near 0, wait for `reset` first. A read that keeps failing is a report, not a pass. |
| `merge-rejected` | GitHub refused, for a conflict or branch protection. Run the gate once more, because after a sibling's land it reads `behind-base` and that row applies. A second `merge-rejected` on this land: show it and stop. |
| `redirected`, `origin`, `usage` | Fix the call or report it. |

### Retry a timing failure

Allow one rerun of the failed check on the same head across `babysit` and `land`. Check the run history first. Only retry when a single test failed from a timeout or resource starvation, the file is outside the diff and the test predates the PR. Verify the test exists on the base. Never retry a failed value assertion under this rule.

Use `ci_rerun` in T3 Code or `gh run rerun <id> --failed` elsewhere. Record the run and attempt. If it fails again, stop and report it. After a successful rerun, recheck CI on that head and repeat the gate if landing.

## Retire the merged run

Work from outside the retiring worktree. In the canonical checkout (`$MAIN_WT`), update `main` with `git -C "$MAIN_WT" pull --ff-only` only when it's checked out there. Leave unrelated checkouts alone.

- **Binding check.** The local head branch and its worktrees belong to this run only when `isCrossRepository` is false and the local tip equals or is an ancestor of the merged head SHA (`git -C $MAIN_WT merge-base --is-ancestor <local tip> <merged head SHA>`). Otherwise (fork PR, advanced/diverged branch, or unreachable SHA), report them as residue and leave them alone.
- **Worktrees.** Remove with `git -C $MAIN_WT worktree remove <path>` from outside it, without `--force`. Git refuses dirty or untracked non-ignored files: leave and report. `.flow-scratch/` is ignored and leaves with its worktree. A detached worktree under `.flow-worktrees/` whose commit is in the PR's history is residue for the user, never removed: ancestry doesn't prove this run made it.
- **Local branch.** After removing its worktrees, recheck the binding above before `git -C "$MAIN_WT" branch -D <head branch>`. Prune stale refs with `git -C "$MAIN_WT" fetch --prune`.
- **Remote branch.** When `isCrossRepository` is false, run `node <plugin-root>/scripts/lint-actions.mjs delete-remote-branch $MAIN_WT <head branch> --expect <merged head SHA>` with the full SHA, after removing the local worktree and branch. It deletes under a lease only when origin's tip equals that SHA and no open PR heads or targets it. Report any `trackedBy` branches or refusals as residue; "Doesn't exist on origin" is fine. Skip on fork PRs and say so.
- **Claim tags.** For each closed issue, `git -C $MAIN_WT ls-remote origin refs/tags/flow-claim-issue-<N>` must print nothing. Report a surviving tag with its SHA and never delete it: another run might hold it.
- **Evidence verification.** Never delete, force-push or rewrite `flow-evidence`. If this PR published images, verify one with `gh api --hostname <origin host> -H 'Accept: application/vnd.github.object+json' 'repos/<owner>/<repo>/contents/<path>?ref=<sha>' --jq .sha`. Use the origin's literal owner and repo and percent-encode the path. The `{owner}/{repo}` placeholders follow `GH_REPO`.
- **Per-worktree resources.** If the repo's `AGENTS.md` documents per-worktree teardown (test DBs, containers), run it best effort and never touch shared or canonical instances (`docker` and `ls` are in `land`'s Claude tool allowlist for that alone).

Read back worktrees, local and remote branches and claim tags. List anything left and why. Report the run retired only after confirming cleanup.
