# issue reference

## Claim outcomes and retries

Read `result` in the claim's JSON. For `claimed`, follow [issue §2](SKILL.md#2-claim). If the body changes during the run, flag the change and keep the original acceptance criteria.

- `refused` leaves nothing behind. Read `reason`. Send `not-ready` or `no-acceptance-criteria` through `prep`. Only the user clears a blocking label. For `live-run`, report the owner from `found`. On `body-moved`, recheck the changed spec. In a chain, return `body-moved` and `missing-ancestor` to the coordinator for the user. Fix or report other causes.
- `held` means another run holds the claim tag. Stop.
- `unknown` means the outcome or cleanup is uncertain. Retry only with an empty `retained` list. Wait 5, 15 and 45 seconds before the three foreground retries. If anything remains or retries run out, stop and report `reason`, `retained` and `cleanup` verbatim. Leave other runs' tags alone. Report stale tags with branch and PR state.

Use `--kind` only to override the default. A `bug` uses `fix`, `documentation` without `enhancement` uses `chore` and the rest use `feat`.

## Early checkpoint review

On a `standard` or `high` run, review a verified checkpoint early if later work depends on a risky assumption. Use its real ancestor-to-head range, including interleaved commits. Cover every file under invariant 1. Only let writers continue if the reviewer has a separate pinned worktree (see [delegate §3](../delegate/SKILL.md#3-read-only-children)).

Count fixes against the shared `babysit` budget. You still need review on the final head.

## Suspending a run

Finish the following before asking a blocking question. The user may be away.

1. Let workers about to commit finish. Cancel the rest and wait for each to stop, including any you can't cancel. A late commit could otherwise slip into the push. Verify writers against git, save review results and remove the detached review worktrees.
2. Finish authorized commits, pushes, journal entries, labels and comments. If the decision concerns whether material may be pushed, hold the push and keep that material private. Other trust decisions don't prevent an already authorized feature-branch push.
3. Remove watchers and scheduled wakes per `babysit` §Waiting.
4. Record the current acceptance criteria digest, head SHA and issue `updatedAt` where available.
5. Ask through the host's question tool, or in the final response if unavailable. Give two to four options with your recommendation and reason first.

Recheck those values before acting on the answer. If any changed, journal `stale-answer-rejected`, keep `needs-human`, read the new state and ask again. Clear `needs-human` only after a successful recheck.
