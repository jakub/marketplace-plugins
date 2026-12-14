# Labels and the ready-for-agent contract

## The labels

`lint-actions.mjs survey` compares GitHub labels against the name, color and description in this table. Keep the header cells intact. Use lowercase letters and hyphens for names, one six-digit lowercase hex color per lane and descriptions of at most 100 code points without `/`. GitHub displays these descriptions across repositories.

| label | lane | color | description (verbatim) |
|---|---|---|---|
| `needs-triage` | intake | `fbca04` | Untriaged intake; exits only through the prep stage |
| `agent-found` | intake | `fbca04` | Scheduled-hunter quarantine: verified + deduped, not human-reviewed |
| `ready-for-agent` | staging | `0e8a16` | Design-hardened per the label contract; eligible for the issue stage |
| `in-progress` | active | `1d76db` | Claimed by an issue stage run: assignee + this label |
| `needs-info` | blocked | `b60205` | Blocked on an answer only the human has |
| `needs-human` | blocked | `b60205` | Run escalated: adjudicated-real blockers survived the fix loop |
| `needs-rebase` | blocked | `b60205` | Worktree conflicts with moved main |
| `wontfix` | buried | `6e6e6e` | Buried by human decision; agents never resurrect |
| `deferred` | buried | `6e6e6e` | Consciously parked; agents never resurrect |

Type modifiers stack with any label and keep GitHub's stock colors and descriptions: `bug` (`d73a4a`), `enhancement` (`a2eeef`), `documentation` (`0075ca`).

## Rules

- Give each open issue one lifecycle label. A blocker can sit beside the label it interrupts. The claim requires `ready-for-agent` alone among lifecycle labels. Report stacked labels and leave them for the user.
- Report extra labels. Deleting one strips it from every issue in the repo.
- Create issues only through `prep` or an approved `land` follow-up. Only `prep` qualifies new work for `ready-for-agent`. Neither stage files into `agent-found`.
- `issue-claim.mjs` holds a tag on origin while it publishes the branch and verifies the assignment and `in-progress` label. After release, the branch, worktree and PR show the run is live. Report a leftover tag to the user.

## The ready-for-agent contract

Check all six before marking an issue ready.

1. **Goal.** Someone new to the project can tell who's affected and what should change.
2. **Approach.** Record agreed decisions and link lasting ones to ADRs, or say which choices the implementer can make.
3. **Evidence.** Use one `## Acceptance Criteria` section with a flat checklist. Start each `- [ ]` item at the left margin and indent its `evidence:` sub-bullet naming a repeatable check with a result a reviewer can open in a browser. Claim and review use that order to identify each criterion.
4. **Open questions.** Resolve design questions and clear `needs-triage` and any blocking labels before work starts.
5. **Scope.** The work fits one repository and one PR.
6. **Prior work.** Link relevant closed or `wontfix` issues and explain what changed before revisiting a decision.

## Reconciling labels

Only apply changes when the user asks for setup or label reconciliation. A [drift audit](drift-audit.md) stops at reporting.

1. Run `node <plugin-root>/scripts/lint-actions.mjs survey <repo>`. Create each label in `labels.missing` with `gh label create`, and fix each one in `labels.drifted` with `gh label edit`. Report `labels.extra` for the human, and delete nothing.
2. Check all ready issues against the six requirements. For a failed check, use `node <plugin-root>/scripts/lint-actions.mjs relabel <repo> <N> --from ready-for-agent --to needs-triage --seen <updatedAt> --reason <the_failed_point>`.
3. Use the same command with `--from none --to needs-triage` for an unlabeled issue, or `--from in-progress --to ready-for-agent` for an abandoned claim after six hours without updates. Always use the survey's `updatedAt`. The executor rechecks the issue and refuses conflicting labels or a live claim.
4. Report a verdict per issue and what changed.
