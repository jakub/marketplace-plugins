#!/usr/bin/env node
// Smoke for the tree snapshot the prep and issue stages take around their read-only seats. The
// interesting property is not that the digests exist but that each one moves for its own reason,
// so this changes one thing at a time against a throwaway repository and asserts which digest
// noticed. No network and no fake git: the guarantee is git's own.
// Run: node test/flow/smoke-tree-snapshot.mjs

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SNAPSHOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugins', 'flow', 'scripts', 'tree-snapshot.mjs')
const tmp = mkdtempSync(join(tmpdir(), 'flow-tree-snapshot-'))
const repo = join(tmp, 'repo')

const gitEnv = {
  ...process.env,
  HOME: tmp,
  GIT_CONFIG_GLOBAL: join(tmp, 'no-such-gitconfig'),
  GIT_CONFIG_SYSTEM: join(tmp, 'no-such-gitconfig'),
  GIT_AUTHOR_NAME: 'flow smoke',
  GIT_AUTHOR_EMAIL: 'smoke@example.invalid',
  GIT_COMMITTER_NAME: 'flow smoke',
  GIT_COMMITTER_EMAIL: 'smoke@example.invalid',
}
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: gitEnv })
const snapshot = (at = repo) => JSON.parse(execFileSync(process.execPath, [SNAPSHOT, at], { encoding: 'utf8', env: gitEnv }))
const moved = (before, after) => Object.keys(before).filter((key) => before[key] !== after[key]).sort()

let checks = 0
const ok = (line) => {
  checks++
  console.log(`  ok: ${line}`)
}

execFileSync('git', ['init', '-q', '-b', 'main', repo], { env: gitEnv })
writeFileSync(join(repo, 'tracked.txt'), 'one\n')
git('add', 'tracked.txt')
git('commit', '-qm', 'seed')
writeFileSync(join(repo, 'loose.txt'), 'before\n')

const first = snapshot()
assert.deepEqual(Object.keys(first).sort(), ['cached', 'diff', 'head', 'status', 'untracked'])
const { head: firstHead, ...digests } = first
assert.ok(Object.values(digests).every((digest) => /^[0-9a-f]{64}$/.test(digest)), 'a digest is not sha256 hex')
assert.equal(firstHead, git('rev-parse', 'HEAD').trim(), 'head is not the checkout\'s HEAD commit')
assert.deepEqual(moved(first, snapshot()), [], 'two snapshots of one unchanged tree disagree')
ok('four sha256 digests and the HEAD commit, and an unchanged tree snapshots the same twice')

// The case the porcelain status cannot see on its own: same path, same mode, different bytes.
// Without the tar stream a seat could rewrite every untracked file and every digest would hold.
writeFileSync(join(repo, 'loose.txt'), 'after\n')
const rewritten = snapshot()
assert.deepEqual(moved(first, rewritten), ['untracked'], 'rewriting an untracked file moved the wrong digests')
ok('rewriting an untracked file, name and all else equal, moves untracked and nothing else')

// Staging is the other direction: the index changes, and the untracked stream must not.
writeFileSync(join(repo, 'tracked.txt'), 'two\n')
git('add', 'tracked.txt')
const staged = snapshot()
assert.ok(moved(rewritten, staged).includes('cached'), 'staging a tracked file did not move the cached digest')
assert.equal(staged.untracked, rewritten.untracked, 'staging a tracked file moved the untracked digest')
ok(`staging a tracked file moves ${moved(rewritten, staged).join(' and ')}, and leaves untracked alone`)

// Scratch under an excluded .flow-scratch/ in a linked worktree, the shape an issue run has: the
// exclude lives in the common git directory, so it binds there, and scratch moves no digest
// because it never ships. A file beside it that is not excluded still moves the untracked digest.
const linked = join(tmp, 'linked')
git('worktree', 'add', '-q', '-b', 'feat/x', linked)
writeFileSync(join(repo, '.git', 'info', 'exclude'), '/.flow-scratch/\n', { flag: 'a' })
const beforeScratch = snapshot(linked)
mkdirSync(join(linked, '.flow-scratch'))
writeFileSync(join(linked, '.flow-scratch', 'review-notes.md'), 'a note\n')
assert.deepEqual(moved(beforeScratch, snapshot(linked)), [], 'a write under the excluded .flow-scratch/ moved a digest')
writeFileSync(join(linked, 'stray.md'), 'not scratch\n')
assert.ok(moved(beforeScratch, snapshot(linked)).includes('untracked'), 'an unexcluded write beside the scratch moved no untracked digest')
ok('a write under an excluded .flow-scratch/ in a linked worktree moves no digest, and one beside it does')

// A seat that checks out another commit leaves a clean tree behind: no status line, no diff, the
// same untracked files. Only the commit says the review read something else.
const detached = join(tmp, 'detached')
git('worktree', 'add', '-q', '--detach', detached, 'HEAD')
const pinned = snapshot(detached)
execFileSync('git', ['-C', detached, 'commit', '-q', '--allow-empty', '-m', 'another clean commit'], { env: gitEnv })
const walked = snapshot(detached)
assert.deepEqual(moved(pinned, walked), ['head'], 'a checkout that moved to another clean commit moved something other than head, or nothing')
execFileSync('git', ['-C', detached, 'checkout', '-q', '--detach', pinned.head], { env: gitEnv })
assert.deepEqual(moved(pinned, snapshot(detached)), [], 'a checkout back at the pinned commit does not snapshot as it did')
ok('a checkout moved to another clean commit moves head and no digest, and moving it back restores the snapshot')

const unborn = join(tmp, 'unborn')
execFileSync('git', ['init', '-q', '-b', 'main', unborn], { env: gitEnv })
assert.equal(snapshot(unborn).head, null, 'a repository with no commit did not snapshot head as null')
ok('a repository with no commit yet snapshots head as null')

// A path that is not a worktree has to fail loudly. A snapshot that quietly returns digests for
// the wrong tree is worse than no snapshot: the reconcile would compare two of them and pass.
let refused = null
try {
  execFileSync(process.execPath, [SNAPSHOT, tmp], { encoding: 'utf8', env: gitEnv, stdio: 'pipe' })
} catch (error) {
  refused = error
}
assert.ok(refused !== null, 'a path outside any repository returned a snapshot')
assert.equal(refused.status, 1, `expected exit 1, got ${refused.status}`)
assert.match(String(refused.stderr), /is not a git worktree/)
assert.equal(String(refused.stderr).trim().split('\n').length, 1, 'the refusal is more than one line')
ok(`a path that is not a worktree exits 1 with one line: ${String(refused.stderr).trim()}`)

console.log(`\ntree snapshot: ALL PASS (${checks} checks)`)
