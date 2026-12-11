# Before deleting a workaround, establish why it exists and what covers that need now.

Look beyond direct callers. A plugin host can resolve a file by name, a config entry can register it and a fallback may only run on recovery. Check the introducing change and the tests that protect the behavior.

Remove the workaround when you can show the constraint has gone or its replacement handles the case. Don't preserve an obsolete interface just because it once had a purpose.
