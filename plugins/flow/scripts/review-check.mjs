#!/usr/bin/env node
// review-check: does a reviewer's result file account for every file a diff changed?
//
//   node review-check.mjs --base <rev> --head <rev> --result <file> [--repo <dir>]
//
// The orchestrator's brief names an absolute result path, the reviewer writes its JSON there, and
// this script reads that file. It never reads stdin: a result retyped through a prompt is not the
// reviewer's own record. The result must match RESULT_SCHEMA in lib/review-contract.mjs.
//
// The expected set is `git diff --numstat -z --no-renames <base> <head>` at the two revisions
// resolved to SHAs, so a rename expects both its old and new path and a deletion is a path.
// A numstat row of `-\t-` is a binary file: it is reported under `binary`, outside the required set.
// git decides that from the file's bytes. The diff reads no `.gitattributes` (an empty tree as
// --attr-source) and no global or system attributes file, because a `.gitattributes` in the
// reviewed change that marks source `binary` or `-diff` would otherwise take it out of the
// required set. git still reads `$GIT_DIR/info/attributes`, which no commit can change.
// --attr-source needs git 2.40; an older git fails the diff, and that is exit 2.
// Each expected text path lands in exactly one of three places:
//   read          listed under coverage.read alone      accounted for
//   insufficient  listed under partial or unopened      never counts as reviewed, whatever read says
//   unaccounted   listed nowhere
//
// A coverage entry is made repository-relative first (an absolute path inside the repo, a leading
// `./`), so `./a`, `a` and `<repo>/a` are one file. It names diff path P when it is P, or P, a
// space and a note in parentheses; an exact match wins, otherwise the longest such P.
//
// stdout is one JSON report: {ok, base, head, expected, unaccounted, insufficient, binary}.
// Exit 0 only when unaccounted and insufficient are both empty; 1 when either holds a path;
// 2 for bad usage, an unreadable or schema-invalid result, or a diff git cannot produce.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateResult } from '../lib/review-contract.mjs'

const USAGE = 'usage: review-check.mjs --base <rev> --head <rev> --result <file> [--repo <dir>]'

function die(message, code = 2) {
  process.stderr.write(`review-check: ${message}\n`)
  process.exit(code)
}

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]
    if (!['--base', '--head', '--result', '--repo'].includes(key) || argv[i + 1] === undefined) die(USAGE)
    out[key.slice(2)] = argv[i + 1]
  }
  for (const need of ['base', 'head', 'result']) if (!out[need]) die(`--${need} is required. ${USAGE}`)
  return out
}

function git(cwd, args, options = [], env = process.env) {
  return execFileSync('git', [...options, '-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], env })
}

export function diffPaths(numstat) {
  const text = []
  const binary = []
  for (const row of numstat.split('\0').filter(Boolean)) {
    const [added, deleted, ...rest] = row.split('\t')
    const path = rest.join('\t')
    if (added === '-' && deleted === '-') binary.push(path)
    else text.push(path)
  }
  return { text, binary }
}

export function normalize(entry, root) {
  const rel = isAbsolute(entry) && (entry === root || entry.startsWith(root + sep)) ? relative(root, entry) : entry
  return rel.replace(/^(?:\.\/)+/, '').split(sep).join('/')
}

function resolveEntry(path, files) {
  if (files.has(path)) return path
  if (!path.endsWith(')')) return null
  let longest = null
  for (const file of files) if (path.startsWith(`${file} (`) && (longest === null || file.length > longest.length)) longest = file
  return longest
}

function bucket(result, root, files) {
  const named = (key) => {
    const hit = new Set()
    for (const entry of result.coverage[key]) {
      const file = resolveEntry(normalize(entry, root), files)
      if (file !== null) hit.add(file)
    }
    return hit
  }
  return { read: named('read'), partial: named('partial'), unopened: named('unopened') }
}

export function classify(result, root, text) {
  const files = new Set(text)
  const { read, partial, unopened } = bucket(result, root, files)
  const unaccounted = []
  const insufficient = []
  for (const file of text) {
    if (partial.has(file) || unopened.has(file)) insufficient.push(file)
    else if (!read.has(file)) unaccounted.push(file)
  }
  return { unaccounted, insufficient }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const repo = resolve(args.repo ?? process.cwd())
  let root, base, head, numstat
  try {
    root = git(repo, ['rev-parse', '--show-toplevel']).trim()
    base = git(root, ['rev-parse', '--verify', `${args.base}^{commit}`]).trim()
    head = git(root, ['rev-parse', '--verify', `${args.head}^{commit}`]).trim()
    const emptyTree = git(root, ['hash-object', '-t', 'tree', '--stdin']).trim()
    numstat = git(root, ['diff', '--no-ext-diff', '--numstat', '-z', '--no-renames', base, head],
      [`--attr-source=${emptyTree}`, '-c', 'core.attributesFile=/dev/null'], { ...process.env, GIT_ATTR_NOSYSTEM: '1' })
  } catch (error) {
    die(`git could not produce the diff: ${String(error.stderr ?? error.message).split('\n')[0]}`)
  }
  let result
  try { result = JSON.parse(readFileSync(args.result, 'utf8')) } catch (error) { die(`cannot read the result file ${args.result}: ${error.message}`) }
  const problems = validateResult(result)
  if (problems.length) die(`the result file breaks the schema:\n${problems.slice(0, 10).join('\n')}`)
  const { text, binary } = diffPaths(numstat)
  const { unaccounted, insufficient } = classify(result, root, text)
  const ok = unaccounted.length === 0 && insufficient.length === 0
  process.stdout.write(`${JSON.stringify({ ok, base, head, expected: text, unaccounted, insufficient, binary }, null, 2)}\n`)
  process.exit(ok ? 0 : 1)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
