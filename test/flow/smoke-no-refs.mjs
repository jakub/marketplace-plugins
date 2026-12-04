#!/usr/bin/env node
// Smoke for dead references: nothing in plugins/, scripts/, test/, README.md, AGENTS.md or
// .coderabbit.yaml names the delegation server, the seat layer, their launchers or their module
// files, all deleted in issue #57. The needles are built from fragments so this file never
// matches itself.
// Run: node test/flow/smoke-no-refs.mjs

import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const SCOPE = [
  'plugins',
  'scripts',
  'test',
  'README.md',
  'AGENTS.md',
  '.coderabbit.yaml',
]

const NEEDLES = [
  ['flow', '_delegate'], ['delegate', '_to_'], ['delegation', '_'], ['seat', '.mjs'],
  ['seat', '-guard'], ['t3', '-store'], ['install', '-delegate'],
  ['seat', '-policy'], ['seat', '-store'], ['state', '-dir.mjs'], ['elicitation', '-guard'],
].map((parts) => parts.join(''))
// A module of the deleted server's folder, by path. The folder name alone is not a needle, because
// the delegate skill lives in a folder of the same name and holds no .mjs.
const SERVER_FOLDER = ['dele', 'gate/'].join('')
const SERVER_MODULE = new RegExp(`${SERVER_FOLDER}[\\w.-]+\\.mjs`)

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

const hits = (text) => [...NEEDLES.filter((needle) => text.includes(needle)), ...(text.match(SERVER_MODULE) ?? [])]

for (const needle of NEEDLES) {
  check(`positive control: ${needle.length}-char needle is caught`, hits(`x ${needle} y`).includes(needle), needle)
}
for (const path of [`plugins/flow/${SERVER_FOLDER}runner.mjs`, `\`${SERVER_FOLDER}codex-app-server.mjs\``, `from '../${SERVER_FOLDER}schema.mjs'`]) {
  check('positive control: a module path in the deleted server folder is caught', hits(`x ${path} y`).length === 1, path)
}
for (const clean of ['delegate task seat guard', `skills/${SERVER_FOLDER}SKILL.md`, `skills/${SERVER_FOLDER}reference.md`, `the ${SERVER_FOLDER} folder`, 'seat policy and a state dir', 'child-policy.mjs']) {
  check('positive control: clean text is not flagged', hits(clean).length === 0, clean)
}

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
console.log(`no-refs: ALL PASS (${NEEDLES.length + 1} needles, ${scanned} files)`)
