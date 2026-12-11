# At a retry boundary, account for success with a lost reply.

The server can commit before the client times out. What can a new process establish from durable state alone? Give the operation an identity that survives retries. Reconcile that identity before repeating a side effect.

Try stopping after the write but before acknowledgement. On restart, check for duplicates, stranded work and cleanup that could touch a replacement owner. If each failed commit starts another expensive attempt, show where the retry budget advances.
