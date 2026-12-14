# Review a pinned diff

A clean review applies to one exact pair of commits. Keep the reviewer on that pair even if the writer keeps working.

For a complete Flow issue, also follow [spec conformance](conformance.md). Use steps 1, 2 and 4 for each seat, with the brief and result format for its job. Run step 5 with both reports. Early checkpoints and standalone PRs without a Flow issue only need the diff review below.

1. Resolve `base` and `head` to full SHAs. From the canonical checkout, create a detached worktree. Use a fresh slug for each review.
   ```sh
   git worktree add --detach <repo>/.flow-worktrees/review-<slug>-<head12> <head>
   mkdir -p <review-worktree>/.flow-scratch
   grep -qxF '/.flow-scratch/' <repo>/.git/info/exclude || echo '/.flow-scratch/' >> <repo>/.git/info/exclude
   ```
   Issue claims already add this shared exclusion. It keeps results and probes out of the snapshot.
2. Snapshot the review worktree per [delegate §3](SKILL.md#3-read-only-children). Give the reviewer the brief from `babysit` §Rounds, both SHAs and the worktree. For adversarial review include the full `REVIEW_INSTRUCTION` from `lib/review-contract.mjs`. Delegated reviewers don't load `reader.md`.
3. Allow writes only in that worktree's `.flow-scratch/`. Have the reviewer write the result once by shell redirect to `<review-worktree>/.flow-scratch/review-<slug>.json`. Include this example in the brief.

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
4. Check that `git -C <review-worktree> rev-parse HEAD` still prints the pinned head and repeat the snapshot. If either changed, discard the result and investigate before repeating the review.
5. Check the original file on disk. Retyping it from chat loses the record of what the reviewer read. For a complete issue review, append all three [conformance flags](conformance.md#check-both-reports).
   ```sh
   node <plugin-root>/scripts/review-check.mjs --base <base-sha> --head <head-sha> --result <result-file> --repo <review-worktree>
   ```

## Read the report

- **Exit 0** means every required text path was reported read and any requested criterion coverage is complete. Inspect `binary` separately. Triage findings and `conformance.attention` per `babysit` even when coverage passes.
- **Exit 1** lists `unaccounted` and `insufficient` paths. Keep the findings. Send those paths to a fresh reviewer at the same pins, then check both files together with `--result <first> --result <follow-up>`. One complete read covers a path. Two partial reads don't.
- **Exit 2** means the check failed, for example because a SHA differed or a reproduced finding lacked a command. Correct the invocation or request a fresh result with the error. Retry once.

If a gap or error persists, report the missing review and suspend any stage that requires it. Before cleanup, copy results you need to retain to the issue worktree's `.flow-scratch/` or another approved location. `git worktree remove <review-worktree>` deletes ignored files too.
