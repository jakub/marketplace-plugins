#!/usr/bin/env node
// review-check: do the reviews account for every changed file and every claimed criterion?
//
//   node review-check.mjs --base <rev> --head <rev> --result <file> [--result <file>]... [--repo <dir>]
//     [--issue <issue.md> --ac-digest <claim digest> --conformance <file>]
//
// For a complete issue review, check one independent conformance report alongside the diff
// results. Count top-level task items in the original section, in order. The digest binds those
// ordinals to the claim. Which ADR decisions apply and whether the evidence holds take judgment.
// An exit 0 can still carry findings and conformance.attention. Triage both before calling it clean.
//
// The orchestrator's brief names an absolute result path, the reviewer writes its JSON there, and
// this script reads that file. It never reads stdin: a result retyped through a prompt is not the
// reviewer's own record. Each result must match its schema in lib/review-contract.mjs, and its
// `base` and `head` must be the full SHAs this run resolves --base and --head to: coverage
// written for another range describes another diff, even where the two change the same paths.
//
// The expected set is the paths of `git diff --numstat -z --no-renames <base> <head>` at the two
// revisions resolved to SHAs, so a rename expects both its old and new path and a deletion is a
// path. numstat gives the paths and nothing else. Its `-\t-` for a binary file is never trusted,
// because an attributes file decides it and `$GIT_DIR/info/attributes` is one no option turns
// off: a seat that marked source `binary` there would take it out of the required set. A path is
// binary when its blob at head, or at base for a path head no longer has, holds a NUL byte in its
// first 8000 bytes, which is git's own test with no attributes. A binary path is reported under
// `binary`, outside the required set. A path where head holds something other than a blob, a
// submodule's gitlink for one, is text and required, whatever base held there. So is a path with
// no blob at either revision.
//
// Two switches in the checkout change what git reads without touching either commit, so a seat
// that can write there can flip them, and both are overridden. Every git call runs with
// GIT_NO_REPLACE_OBJECTS set, because `git replace <head> <base>` makes head read as base and the
// diff empty, under refs/replace/ or wherever GIT_REPLACE_REF_BASE points. The diff runs with
// --ignore-submodules=none, because a submodule set to `ignore = all`, in .gitmodules, in the
// local config or through diff.ignoreSubmodules, drops its gitlink from the paths.
//
// Each result puts an expected text path in one of three places:
//   read          listed under coverage.read alone      accounted for
//   insufficient  listed under partial or unopened      never counts as reviewed, whatever read says
//   unaccounted   listed nowhere
// With several results, a scoped follow-up beside the review it completes, a path is read when
// one result reads it, insufficient when none does and one lists it, and unaccounted when none
// names it. So a result that reads a path whole completes another that left it partial, unopened
// or out, and a result that contradicts itself about a path never reads it.
//
// A coverage entry is made repository-relative first (an absolute path inside the repo, a leading
// `./`), so `./a`, `a` and `<repo>/a` are one file. It names diff path P when it is P, or P, a
// space and a note in parentheses; an exact match wins, otherwise the longest such P.
//
// stdout is one JSON report: {ok, base, head, expected, unaccounted, insufficient, binary, findings, conformance?},
// where `findings` summarizes total, in_scope, out_of_scope, probed, by_basis, and by_severity
// across all supplied result files.
// Exit 0 for complete coverage; 1 for a path gap or missing, duplicate or unexpected criterion;
// 2 for bad usage, an unreadable or schema-invalid result (including `basis: "reproduced"` without
// a probe command or any finding without `probe.observed`), a result written for another range, or
// a diff git cannot produce.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BASIS, SEVERITY, validateConformance, validateResult } from '../lib/review-contract.mjs'
import { acceptanceCriteria, bodyDigest } from './issue-claim.mjs'

const USAGE = 'usage: review-check.mjs --base <rev> --head <rev> --result <file> [--result <file>]... [--repo <dir>] [--issue <file> --ac-digest <sha256> --conformance <file>]'
const SNIFF_BYTES = 8000
const GIT_ENV = { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' }

function die(message, code = 2) {
  process.stderr.write(`review-check: ${message}\n`)
  process.exit(code)
}

function parseArgs(argv) {
  const out = { result: [] }
  const spec = ['--issue', '--ac-digest', '--conformance']
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]
    if (!['--base', '--head', '--result', '--repo', ...spec].includes(key) || !argv[i + 1]) die(USAGE)
    if (key === '--result') out.result.push(argv[i + 1])
    else if (Object.hasOwn(out, key.slice(2))) die(`duplicate ${key}. ${USAGE}`)
    else out[key.slice(2)] = argv[i + 1]
  }
  const supplied = spec.filter((key) => out[key.slice(2)])
  if (supplied.length && supplied.length !== spec.length) die(USAGE)
  for (const need of ['base', 'head']) if (!out[need]) die(`--${need} is required. ${USAGE}`)
  if (out.result.length === 0) die(`--result is required. ${USAGE}`)
  return out
}

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: GIT_ENV, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
}

const diffPaths = (numstat) => numstat.split('\0').filter(Boolean).map((row) => row.split('\t').slice(2).join('\t'))

// The first SNIFF_BYTES of a blob, or null when the revision holds no blob at that path. git is
// stopped once it has written that much, which Node reports as ENOBUFS with the bytes it took.
function blobStart(root, revision, path) {
  const run = spawnSync('git', ['-C', root, 'cat-file', 'blob', `${revision}:${path}`], { env: GIT_ENV, maxBuffer: SNIFF_BYTES, stdio: ['ignore', 'pipe', 'ignore'] })
  if (run.error && run.error.code !== 'ENOBUFS') throw run.error
  return run.error || run.status === 0 ? run.stdout.subarray(0, SNIFF_BYTES) : null
}

// What a revision's tree holds at each path: `blob` for a file or a symlink, `commit` for a gitlink.
function entryTypes(root, revision) {
  const types = new Map()
  for (const row of git(root, ['ls-tree', '-r', '-z', '--full-tree', revision]).split('\0').filter(Boolean)) {
    const tab = row.indexOf('\t')
    types.set(row.slice(tab + 1), row.slice(0, tab).split(' ')[1])
  }
  return types
}

function isBinary(root, base, head, path, atHead) {
  const held = atHead.get(path)
  if (held !== undefined && held !== 'blob') return false
  const start = blobStart(root, held === 'blob' ? head : base, path)
  return start !== null && start.includes(0)
}

function normalize(entry, root) {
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

function classify(results, root, text) {
  const files = new Set(text)
  const read = new Set()
  const short = new Set()
  for (const result of results) {
    const own = bucket(result, root, files)
    for (const file of files) {
      if (own.partial.has(file) || own.unopened.has(file)) short.add(file)
      else if (own.read.has(file)) read.add(file)
    }
  }
  const unread = text.filter((file) => !read.has(file))
  return { unaccounted: unread.filter((file) => !short.has(file)), insufficient: unread.filter((file) => short.has(file)) }
}

function summarizeFindings(results) {
  const by_basis = Object.fromEntries(BASIS.map((key) => [key, 0]))
  const by_severity = Object.fromEntries(SEVERITY.map((key) => [key, 0]))
  let total = 0
  let in_scope = 0
  let out_of_scope = 0
  let probed = 0
  for (const result of results) {
    for (const finding of result.findings) {
      total += 1
      if (finding.in_scope) in_scope += 1
      else out_of_scope += 1
      by_basis[finding.basis] += 1
      by_severity[finding.severity] += 1
      if (finding.probe.command.trim() !== '') probed += 1
    }
  }
  return { total, in_scope, out_of_scope, probed, by_basis, by_severity }
}

function readReview(file, validate, base, head) {
  let result
  try { result = JSON.parse(readFileSync(file, 'utf8')) } catch (error) { die(`cannot read the result file ${file}: ${error.message}`) }
  const problems = validate(result)
  if (problems.length) die(`the result file ${file} breaks the schema:\n${problems.slice(0, 10).join('\n')}`)
  if (result.base !== base || result.head !== head) {
    die(`the result file ${file} was written for ${result.base.slice(0, 80)}..${result.head.slice(0, 80)}, and this run checks ${base}..${head}. A result counts only for the range its base and head name by full SHA.`)
  }
  return result
}

function checkConformance(args, base, head) {
  const review = readReview(args.conformance, validateConformance, base, head)
  let criteria
  try { criteria = acceptanceCriteria(readFileSync(args.issue, 'utf8')) } catch (error) { die(`cannot read issue: ${error.message}`) }
  if (!criteria) die('expected a flat checklist under ## Acceptance Criteria in the original issue')
  if (bodyDigest(criteria.section) !== args['ac-digest'] || review.acDigest !== args['ac-digest']) {
    die('the issue section and conformance result must both match the claim acDigest')
  }
  const expected = criteria.ids
  const seen = new Set()
  const duplicates = new Set()
  for (const { id } of review.criteria) {
    if (seen.has(id)) duplicates.add(id)
    seen.add(id)
  }
  const missing = expected.filter((id) => !seen.has(id))
  const unexpected = [...seen].filter((id) => !expected.includes(id))
  const attention = [...review.criteria, ...review.decisions]
    .filter((row) => row.verdict !== 'met')
    .map(({ id, source, verdict }) => ({ id: id ?? source, verdict }))
  return { expected, missing, duplicate: [...duplicates], unexpected, attention }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const repo = resolve(args.repo ?? process.cwd())
  let root, base, head, text, binary
  try {
    root = git(repo, ['rev-parse', '--show-toplevel']).trim()
    base = git(root, ['rev-parse', '--verify', `${args.base}^{commit}`]).trim()
    head = git(root, ['rev-parse', '--verify', `${args.head}^{commit}`]).trim()
    const paths = diffPaths(git(root, ['diff', '--no-ext-diff', '--ignore-submodules=none', '--numstat', '-z', '--no-renames', base, head]))
    const atHead = entryTypes(root, head)
    binary = paths.filter((path) => isBinary(root, base, head, path, atHead))
    const sniffed = new Set(binary)
    text = paths.filter((path) => !sniffed.has(path))
  } catch (error) {
    die(`git could not produce the diff: ${String(error.stderr ?? error.message).split('\n')[0]}`)
  }
  const results = args.result.map((file) => readReview(file, validateResult, base, head))
  const { unaccounted, insufficient } = classify(results, root, text)
  const findings = summarizeFindings(results)
  const conformance = args.conformance ? checkConformance(args, base, head) : undefined
  const complete = !conformance || [conformance.missing, conformance.duplicate, conformance.unexpected].every((ids) => ids.length === 0)
  const ok = unaccounted.length === 0 && insufficient.length === 0 && complete
  process.stdout.write(`${JSON.stringify({ ok, base, head, expected: text, unaccounted, insufficient, binary, findings, conformance }, null, 2)}\n`)
  process.exit(ok ? 0 : 1)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
