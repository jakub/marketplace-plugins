# babysit reference

## Triage edge cases

- **Reproductions.** Check that `probe.command` reaches the failure through an entry point the intended caller can use. If another investigator could resolve a specific uncertainty, give them that question.
  - ❌ Call `parseFrame(null)` directly when the HTTP handler rejects missing bodies.
  - ✅ Send an empty body to the handler and check the response and stored data.
- **`grounded-unresolved`.** For an in-scope or protected finding, ask one concrete question and try to answer it with a reproduction or code trace. Journal the original basis and result separately. If the answer remains unclear, ask the user. Reject other out-of-scope claims only with evidence.
- **Regression tests.** A blocked port tells you nothing about the parser. Run the test where it can reach the alleged failure. If you can't, report the gap and escalate any unsettled claim. A code trace may establish the defect. Say explicitly which tests you couldn't run.
- **External claims.** Ground a ruling about behavior outside the repo, such as a library limit or a protocol event, in pinned source or a probe, never in memory, whether you accept or reject the finding.
- **Protected-topic exclusions.** The one exception to "never reject a protected-topic finding yourself" is the user's own answer recorded in the prep journal: quote it and link it, and only when its exclusion matches this finding's input class exactly, caller, access and trust assumptions included. A missing, ambiguous or changed-premise match goes to the user. An agent-written Risk line and a past dismissal of something similar settle nothing.
- **Repeated findings.** A finding raised again gets the prior reason unless it brings new evidence: a materially different reachable path, a different consequence, a different broken obligation, or a refuted premise. Another reviewer repeating the same repro isn't new evidence. A user-settled decision settles the choice it names, not every implementation of it.
- **Expanding scope.** A remedy that changes the approved responsibility, the supported behavior or the trust posture goes to the user before anyone writes it, even for a real finding. A guardrail that takes on more shell semantics is one; extracting a helper isn't.
- **Attribution note.** Every comment or reply on the PR opens with the charter's attribution note using the public name of the model that wrote it (as the harness reports it) and the user's GitHub login (`gh api user --jq .login`). If the harness names no model, name the harness. Never guess. Keep the attribution inside the callout and the reply outside it, with no signature or second attribution. Check the whole reply, quotes included, for secrets and private details before posting.

## Premise review

Use a fresh read-only reader through `delegate`. Give them the original requirement, recorded decisions, pinned source, findings across batches, attempted fixes and test evidence. Withhold your proposed next fix so they can form their own view. Ask for a short design judgment without a path inventory or conformance report.

> What must the caller be able to rely on? Compare the failures and any regressions the fixes introduced. Which are independent defects, which share a cause, and which expose a missing decision or ask for a new guarantee?
>
> Make the strongest case against continuing this approach. Check it against the source. What other cases follow from the guarantee? Does the fixture reproduce the conditions that matter? Recommend the simplest way to finish, what to stop doing and what evidence would change your mind.

Suppose a grant audit keeps passing despite unexpected access. Earlier fixes covered different connection sources and the running service. Now a package upgrade changes the active policy between audit and enrollment.

- ❌ Ask for one more batch to repeat the audit after upgrades.
- ✅ Trace what enrollment relies on at the first write. Check which events can invalidate the observation, including a restore during the audit. Rehearse both a clean enrollment and a policy change with the project's actual allow-list rules and synthetic accounts. If the spec leaves it open whether approval also promises a successful login, ask the user to settle that boundary before fixing.

## Reply and resolve outside T3 Code

Write the reply to a file so quoted comments stay out of the shell. `gh pr comment` posts at the top level. To answer an inline thread, use `pullRequestReviewThreadId` for the reply. Confirm the reply posted before resolving with `threadId`. Check `thread.isResolved` afterward.

```bash
gh api graphql -f query='mutation($thread: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $thread, body: $body}) {
    comment { url }
  }
}' -f thread=<thread-id> -F body=@<reply-file>

gh api graphql -f query='mutation($thread: ID!) {
  resolveReviewThread(input: {threadId: $thread}) { thread { isResolved } }
}' -f thread=<thread-id>
```

## Show it: capture, mark up and publish

1. **Capture the same interaction twice.** Use synthetic data in separate worktrees. Compare the PR base (or pre-fix head) with the head you'll push. Use the same browser test, data, viewport, theme, device scale and clock. Capture a fixed viewport or element because `markup.mjs` requires equal dimensions. For a new view, label the closest previous state, such as the parent route, or explain in the ledger why no comparison works.
2. **Mark it up.** Run:
   ```bash
   node <plugin-root>/scripts/markup.mjs --before b.png --after a.png --out <name>.png --spec spec.json --legend
   ```
   The spec numbers and labels each change with boxes in after-image pixels: `{"title": "...", "annotations": [{"n": 1, "box": [x, y, w, h], "label": "..."}]}`. `--auto` boxes the pixel diff for a first look, but label every box before publishing. Exit 3 means Playwright didn't resolve: read why. A refusal of a tracked or planted install is the trust check working, so never point into the checkout; pass `--playwright <package.json>` at an install outside the checkout, which a PR from outside the repo's writers always needs. Open the output and inspect it.
3. **Publish it.** Run:
   ```bash
   node <plugin-root>/scripts/evidence-push.mjs <worktree> --pr <N> <file>...
   ```
   It commits the images to `flow-evidence` (never merged, rewritten or deleted) and prints SHA-pinned URLs with ready markdown. Paste the markdown and the legend table into the ledger row or reply. On a public repo the image is world-readable, so check every pixel for secrets, tokens in URLs, real hostnames and personal data before running it.

A later round that changes the same view makes its image stale: capture the pair again. When nothing visible changed, show nothing. When a criterion is visual but no image could make it readable, say so in its ledger row.

## GitHub rate limits

`gh pr view`, `gh pr checks` and the thread mutations use GraphQL, and every session and watcher on the account shares one GraphQL budget. When a read fails, run `gh api rate_limit --jq .resources.graphql`. If `remaining` is near 0, gather through REST, which has its own rate limit, and page every list:

- `gh api repos/<owner>/<repo>/pulls/<n>` for the PR and its head SHA;
- `gh api --paginate repos/<owner>/<repo>/issues/<n>/comments` for top-level comments;
- `gh api --paginate repos/<owner>/<repo>/pulls/<n>/reviews` for review bodies;
- `gh api --paginate repos/<owner>/<repo>/pulls/<n>/comments` for review comments;
- `gh api --paginate repos/<owner>/<repo>/commits/<sha>/check-runs` and `gh api --paginate repos/<owner>/<repo>/commits/<sha>/statuses` for checks.

REST can't tell you whether a thread is resolved, and resolving is GraphQL only, so wait for `reset` before you resolve or call the PR clean. In T3 Code, "Stopped watching, could not read it" usually means this budget ran out: check it before you watch again, and never watch again in a tight loop.
