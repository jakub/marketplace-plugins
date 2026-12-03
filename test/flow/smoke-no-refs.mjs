#!/usr/bin/env node
// Smoke for dead references: no code names the delegation server, the seat layer or their launchers,
// all deleted in issue #57. The needles are built from fragments so this file never matches itself.
// SCOPE is the one list to widen when the check should cover docs and skills as well.
// Run: node test/flow/smoke-no-refs.mjs

import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const SCOPE = [
  'plugins/flow/lib',
  'plugins/flow/hooks',
  'plugins/flow/scripts',
  'plugins/flow/bin',
  'plugins/flow/claude',
  'plugins/flow/hooks.json',
  'plugins/flow/.claude-plugin/plugin.json',
  'plugins/flow/.codex-plugin/plugin.json',
  'plugins/flow/.antigravity-plugin/plugin.json',
  'scripts',
  'test',
]

const NEEDLES = [
  ['flow', '_delegate'], ['delegate', '_to_'], ['delegation', '_'], ['seat', '.mjs'],
  ['seat', '-guard'], ['t3', '-store'], ['install', '-delegate'],
].map((parts) => parts.join(''))

let failures = 0
const check = (name, cond, detail = '') => {
  if (cond) return
  failures++
  console.error(`FAIL ${name}${detail ? `: ${detail}` : ''}`)
}

function* files(path) {
  let info
  try { info = statSync(join(ROOT, path)) } catch { return }
  if (!info.isDirectory()) { yield path; return }
  for (const name of readdirSync(join(ROOT, path)).sort()) {
    if (name === 'node_modules' || name === '.git') continue
    yield* files(join(path, name))
  }
}

const hits = (text) => NEEDLES.filter((needle) => text.includes(needle))

for (const needle of NEEDLES) {
  check(`positive control: ${needle.length}-char needle is caught`, hits(`x ${needle} y`).includes(needle), needle)
}
check('positive control: clean text is not flagged', hits('delegate task seat guard').length === 0)

let scanned = 0
for (const scope of SCOPE) {
  for (const file of files(scope)) {
    scanned++
    const found = hits(readFileSync(join(ROOT, file), 'utf8'))
    check(`${relative('.', file)} names no deleted tool`, found.length === 0, found.join(', '))
  }
}
check('the scope reaches files', scanned > 50, `${scanned} files`)

if (failures) {
  console.error(`no-refs: ${failures} FAILED`)
  process.exit(1)
}
console.log(`no-refs: ALL PASS (${NEEDLES.length} needles, ${scanned} files)`)
