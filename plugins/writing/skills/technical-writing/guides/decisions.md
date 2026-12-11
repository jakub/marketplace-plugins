# Leave enough context to reconsider the choice

A future maintainer can read the code to see what you built. They need the constraint that made you choose it and the cost you were willing to accept. For a proposal, identify the open choice and give your recommendation. For a decision record, say what was agreed and preserve the reasoning as it stood then.

❌ We chose registry validation for flexibility and security.

✅ **Use the registered driver to decide which accounts qualify for full access**

> Two subscriptions can use the same driver under different names. Matching an exact account name would require a Flow change each time someone added an account. Matching a prefix would let an unrelated provider qualify by name.
>
> Flow checks the driver in the local T3 registry. That lets users name their accounts freely. If Flow can't read the registry, it refuses full access even for a legitimate account.
>
> This choice assumes the registry describes the machine running the delegate. Revisit it if we need to support remote accounts.

Give a rejected option enough room to show why a reasonable engineer might have chosen it. Link the evidence or discussion that settled a disputed fact. If the record doesn't say why an option lost, leave that gap visible. A plausible explanation written months later can be mistaken for the original agreement.
