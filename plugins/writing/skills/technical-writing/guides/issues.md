# Give the next engineer a starting point

Someone should be able to pick up the issue next week and reproduce the problem or recognize the missing capability. Put the affected task in the title so they can find it again.

❌ Improve provider instance handling

✅ Allow delegation through a second Gemini subscription

Start with a specific case. For a bug, include the shortest sequence you know that produces the symptom. If you've only seen a report, attribute it. Keep a suspected cause separate from what the reporter observed.

> A user adds a second Antigravity account named `secondAccount` in T3. When they delegate a Gemini task through it, Flow refuses full access. The same request works through the account named `antigravity`.
>
> Users should be able to add another local Antigravity account without changing Flow. A Codex account named `antigravity_fake` must still be refused full access.

Give the implementer a way to tell when they're done. A counterexample often explains a boundary better than another paragraph of scope. Here, the misleading account name rules out a fix that accepts every name beginning with `antigravity`.

Include a design choice when someone has already made it or when it's a constraint. If a question is open, explain which answer would change the work. Keep the current agreement in the issue and link to the discussion for its history.
