# Write for the task at hand

Imagine the reader has the software open beside the page. Where are they stuck? Choose a starting point using the [Diátaxis](https://diataxis.fr/) distinction between learning, doing, looking something up, and understanding why.

- **Tutorial.** Give the learner a small working result early. Show what they should see so they can catch a missed step.
- **How-to.** Start at the reader's actual starting state. Put prerequisites and warnings before the action they affect.
- **Reference.** Organize entries by the names the reader can search for. Include defaults, limits, and failure behavior where they matter.
- **Explanation.** Start with a question. Trace a concrete case through the system until the answer makes sense.

A README can serve several of these needs. Give each a clear heading and link to longer material when it would interrupt the task.

## Example for someone configuring a delegate

❌ Configure the appropriate provider and permissions.

✅ **Use a second Gemini subscription in T3**

> Start in a thread with full access. T3 won't let a child have broader permissions than its parent.
>
> 1. Find the account in `orchestrator_capabilities`. Check that its `driverKind` is `antigravity`.
> 2. Copy that account's `providerInstanceId` into `target.providerInstanceId`. Set `runtimeMode` to `"full-access"`.
>
> If Flow refuses full access, check that the ID matches a locally registered Antigravity account. Changing the display name won't change the registered driver.

Check examples against the version you're documenting. Try the steps from the stated starting point when you can. If you couldn't run them, tell the person requesting the edit what you checked and what still needs a trial.
