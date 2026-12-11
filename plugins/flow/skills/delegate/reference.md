# Delegation problems

## Flow refused the call

Check the account, permissions and first line of the task against [delegate §2](SKILL.md#2-call-delegate_task). If a child needs to publish, ask a question or start another agent, handle that in the parent.

For an unexpected denial, compare the host's actual tool name and input with `lib/child-policy.mjs`. Role detection lives in `lib/child-index.mjs`, merge and file rules in `lib/hook-policy.mjs`. For Antigravity, check `hooks/scripts/agy-guard.mjs` for the payload fields and response format. The marketplace's `test/flow/fixtures/cp0/` records observed payloads. The shell checks catch common mistakes and provide no isolation against hostile code.

## Codex hook trust

After installing or changing Flow, check the Codex instance T3 will actually use. Set its `CODEX_HOME` and put its `codex` first on `PATH`. Verify `codexHome` and `configFile` in the listing. Never run the trust script from a hook or at session startup.

1. List flow's Codex hooks and their content-bound digest:
   ```sh
   node <plugin-root>/scripts/codex-trust.mjs
   ```
   A plain listing exits 0 only when every flow hook is already trusted and enabled; otherwise it exits 1 with `trusted: false`.
2. Show the user the hook list and digest.
3. With the user's approval, write trust bound to that exact digest:
   ```sh
   node <plugin-root>/scripts/codex-trust.mjs --write --expect <digest>
   ```
   The script re-reads the keys, hashes the entire installed plugin tree, writes only flow's keys to `config.toml` (preserving unrelated keys and any `enabled = false` settings), and verifies in a fresh Codex process.

Error kinds:
- `HOOKS_CHANGED`: a plugin file or hook isn't what the user approved. The message says which case you hit. Before the write, the digest didn't match `--expect` and nothing was written. After the write, the files changed while it ran, so `config.toml` may already hold trust for the list the user approved and not for what's installed now. Either way, list again and show the user.
- `HOOKS_MISMATCH`: the installed Codex copy does not match this script's `hooks/codex.json`, or the tree contains a symlink or unreadable entry. Reinstall so hosts match. From the Antigravity install, which names no marketplace, it also means Codex has `flow` installed from two marketplaces with the same hooks file. Run the copy Codex installed instead.
- `CONFIG_CHANGED`: `config.toml` changed during the write. Re-run.
- `HOOKS_UNTRUSTED`: the fresh Codex verification still read an untrusted hook.
