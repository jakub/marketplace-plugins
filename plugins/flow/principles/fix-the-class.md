# When defects recur, find the rule each fix should have preserved.

A tap can act on the wrong tab. A key can answer a prompt that hasn't appeared. Both actions assume the current screen is the one the user saw.

Name a rule that covers both. Inspect the other paths inside the assignment that depend on it. Put the check where those paths meet if doing so makes the implementation simpler. Try a second example that the first narrow patch would miss.

Keep unrelated cleanup out of the fix. If the common cause crosses the approved boundary, explain the decision that remains.
