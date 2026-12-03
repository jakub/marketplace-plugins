#!/usr/bin/env node
// Smoke for lib/review-contract.mjs and scripts/review-check.mjs, run as a child process against
// real temp git repos. It covers a clean pass, missed paths, an all-`unopened` and a `partial`-only
// result (both insufficient), binary files set apart by their bytes whatever any attributes file
// says, a file that became a gitlink (required as text, whatever its base bytes were), a rename
// (old and new path both expected), a deletion, several result files read as one, a
// schema-invalid result and a run with no --result (stdin is never read). It also holds the marked
// block in claude/agents/reader.md byte for byte to REVIEW_INSTRUCTION.
//
// Run: node test/flow/smoke-review-check.mjs
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FINDINGS_SCHEMA, REVIEW_INSTRUCTION, validateResult } from '../../plugins/flow/lib/review-contract.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PLUGIN = join(ROOT, 'plugins', 'flow')
const SCRIPT = join(PLUGIN, 'scripts', 'review-check.mjs')
const TMP = mkdtempSync(join(tmpdir(), 'review-check-'))
process.on('exit', () => rmSync(TMP, { recursive: true, force: true }))

const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }
delete env.T3CODE_THREAD_ID
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env }).trim()
const ok = (text) => console.log(`ok - ${text}`)

function repo(name) {
  const dir = join(TMP, name)
  mkdirSync(dir)
  git(dir, 'init', '-q', '-b', 'main')
  return dir
}
const put = (dir, file, content) => {
  mkdirSync(dirname(join(dir, file)), { recursive: true })
  writeFileSync(join(dir, file), content)
}
const commit = (dir, message) => {
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', message)
  return git(dir, 'rev-parse', 'HEAD')
}
const result = (read = [], partial = [], unopened = []) => ({ findings: [], coverage: { read, partial, unopened } })
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0xff])

let n = 0
const resultFile = (value) => {
  const file = join(TMP, `result-${n++}.json`)
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  return file
}
function runFiles(dir, base, head, files) {
  const child = spawnSync(process.execPath, [SCRIPT, '--base', base, '--head', head, ...files.flatMap((file) => ['--result', file]), '--repo', dir], { encoding: 'utf8', env, input: 'ignored stdin' })
  let report = null
  try { report = JSON.parse(child.stdout) } catch {}
  return { status: child.status, report, stderr: child.stderr }
}
const run = (dir, base, head, value) => runFiles(dir, base, head, [resultFile(value)])
const runAll = (dir, base, head, ...values) => runFiles(dir, base, head, values.map(resultFile))

const dir = repo('main')
put(dir, 'a.txt', 'a\n')
put(dir, 'b.txt', 'b\n')
put(dir, 'old.txt', 'one\ntwo\nthree\nfour\nfive\n')
put(dir, 'gone.txt', 'bye\n')
const base = commit(dir, 'base')
put(dir, 'a.txt', 'a2\n')
put(dir, 'src/new.txt', 'n\n')
put(dir, 'shot.png', PNG)
put(dir, 'demo.webm', WEBM)
git(dir, 'mv', 'old.txt', 'moved.txt')
git(dir, 'rm', '-q', 'gone.txt')
const head = commit(dir, 'change')
const TEXT = ['a.txt', 'gone.txt', 'moved.txt', 'old.txt', 'src/new.txt']

{
  const r = run(dir, base, head, result([...TEXT]))
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(r.report.unaccounted, [])
  assert.deepEqual(r.report.insufficient, [])
  assert.deepEqual([...r.report.expected].sort(), TEXT)
  assert.deepEqual([...r.report.binary].sort(), ['demo.webm', 'shot.png'])
  assert.equal(r.report.base, base)
  assert.equal(r.report.head, head)
  ok('a result that reads every text path passes, and the PNG and webm are listed under binary outside the required set')
}
{
  const r = run(dir, base, head, result(['a.txt']))
  assert.equal(r.status, 1)
  assert.deepEqual([...r.report.unaccounted].sort(), ['gone.txt', 'moved.txt', 'old.txt', 'src/new.txt'])
  assert.deepEqual(r.report.insufficient, [])
  ok('paths named nowhere are unaccounted and fail')
}
{
  const r = run(dir, base, head, result([], [], [...TEXT]))
  assert.equal(r.status, 1)
  assert.deepEqual(r.report.unaccounted, [])
  assert.deepEqual([...r.report.insufficient].sort(), TEXT)
  ok('every path under unopened is insufficient, not accounted for')
}
{
  const r = run(dir, base, head, result(['a.txt', 'gone.txt', 'moved.txt', 'src/new.txt'], ['old.txt']))
  assert.equal(r.status, 1)
  assert.deepEqual(r.report.insufficient, ['old.txt'])
  assert.deepEqual(r.report.unaccounted, [])
  ok('a path listed only under partial is insufficient')
}
for (const [list, contradicted] of [['unopened', result([...TEXT], [], ['a.txt'])], ['partial', result([...TEXT], ['./a.txt (first hunk only)'], [])]]) {
  const r = run(dir, base, head, contradicted)
  assert.equal(r.status, 1, `a path under read and ${list} passed`)
  assert.deepEqual(r.report.insufficient, ['a.txt'])
  assert.deepEqual(r.report.unaccounted, [])
}
ok('a path listed under read and also under partial or unopened is insufficient')
{
  const r = run(dir, base, head, result(['a.txt', 'src/new.txt', 'gone.txt']))
  assert.deepEqual([...r.report.unaccounted].sort(), ['moved.txt', 'old.txt'])
  ok('a git mv expects both the old and the new path')
}
{
  const r = run(dir, base, head, result(['a.txt', 'src/new.txt', 'moved.txt', 'old.txt']))
  assert.equal(r.status, 1)
  assert.deepEqual(r.report.unaccounted, ['gone.txt'])
  ok('a git rm deletion is an expected path')
}
{
  const r = run(dir, base, head, result([join(dir, 'a.txt'), './gone.txt', 'moved.txt (skimmed)', 'old.txt', `${dir}/src/new.txt`]))
  assert.equal(r.status, 0, r.stderr)
  ok('absolute, ./ and (note) forms of a path name the same file')
}
{
  const r = run(dir, base, head, result([...TEXT, 'shot.png', 'demo.webm']))
  assert.equal(r.status, 0)
  assert.deepEqual(r.report.unaccounted, [])
  ok('listing a binary path does not change the verdict')
}
{
  const r = run(dir, base.slice(0, 10), 'main', result([...TEXT]))
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.report.base, base)
  assert.equal(r.report.head, head)
  ok('revisions resolve to SHAs')
}
{
  const attrs = repo('attributes')
  put(attrs, 'lib/guard.mjs', 'export const a = 1\n')
  put(attrs, 'notes.txt', 'one\n')
  const before = commit(attrs, 'base')
  put(attrs, '.gitattributes', '*.mjs binary\nnotes.txt -diff\n')
  put(attrs, 'lib/guard.mjs', 'export const a = 2\n')
  put(attrs, 'lib/new.mjs', 'export const b = 1\n')
  put(attrs, 'notes.txt', 'two\n')
  put(attrs, 'shot.png', PNG)
  const after = commit(attrs, 'mark the source binary')
  const SOURCE = ['.gitattributes', 'lib/guard.mjs', 'lib/new.mjs', 'notes.txt']
  const skipped = run(attrs, before, after, result(['.gitattributes']))
  assert.equal(skipped.status, 1, 'a head that marks its source binary passed with the source unread')
  assert.deepEqual([...skipped.report.unaccounted].sort(), ['lib/guard.mjs', 'lib/new.mjs', 'notes.txt'])
  assert.deepEqual(skipped.report.binary, ['shot.png'])
  const read = run(attrs, before, after, result(SOURCE))
  assert.equal(read.status, 0, read.stderr)
  assert.deepEqual([...read.report.expected].sort(), SOURCE)
  const globalAttributes = join(TMP, 'global-attributes')
  writeFileSync(globalAttributes, '*.txt binary\n')
  git(attrs, 'config', 'core.attributesFile', globalAttributes)
  assert.deepEqual([...run(attrs, before, after, result(['.gitattributes'])).report.unaccounted].sort(), ['lib/guard.mjs', 'lib/new.mjs', 'notes.txt'])
  ok('a .gitattributes in the head, or a core.attributesFile, that marks source binary or -diff does not take it out of the required set, and a real binary stays out')
}
{
  const local = repo('local-attributes')
  put(local, 'src/guard.mjs', 'export const a = 1\n')
  put(local, 'src/gone.mjs', 'export const gone = 1\n')
  put(local, 'old.png', PNG)
  const before = commit(local, 'base')
  put(local, 'src/guard.mjs', 'export const a = 2\n')
  put(local, 'src/new.mjs', 'export const b = 1\n')
  put(local, 'src/late-nul.txt', `${'a'.repeat(8000)}\0`)
  put(local, 'src/long.txt', 'line\n'.repeat(40000))
  put(local, 'shot.png', PNG)
  put(local, 'early-nul.dat', `${'a'.repeat(7999)}\0`)
  put(local, 'big.bin', Buffer.alloc(300000))
  git(local, 'rm', '-q', 'src/gone.mjs', 'old.png')
  const after = commit(local, 'change')
  // $GIT_DIR/info/attributes is the one attributes file no option turns off, and a seat that can
  // write the checkout can write it.
  writeFileSync(join(local, '.git', 'info', 'attributes'), 'src binary\nsrc/** binary\n')
  assert.match(git(local, 'diff', '--numstat', before, after), /^-\t-\tsrc\/guard\.mjs$/m, 'the control failed: git itself does not read src/guard.mjs as binary under info/attributes')
  const SOURCE = ['src/gone.mjs', 'src/guard.mjs', 'src/late-nul.txt', 'src/long.txt', 'src/new.mjs']
  const skipped = run(local, before, after, result([]))
  assert.equal(skipped.status, 1, 'source marked binary in .git/info/attributes passed unread')
  assert.deepEqual([...skipped.report.unaccounted].sort(), SOURCE)
  assert.deepEqual([...skipped.report.expected].sort(), SOURCE)
  assert.deepEqual([...skipped.report.binary].sort(), ['big.bin', 'early-nul.dat', 'old.png', 'shot.png'])
  assert.equal(run(local, before, after, result(SOURCE)).status, 0)
  ok('binary is read from the bytes, a NUL in the first 8000 of the head blob or of the base blob for a deletion, so .git/info/attributes marking source binary changes nothing')
}
{
  const links = repo('gitlinks')
  put(links, 'vendor/blob.bin', PNG)
  put(links, 'vendor/text.txt', 'text\n')
  put(links, 'vendor/gone.bin', PNG)
  put(links, 'keep.txt', 'keep\n')
  const before = commit(links, 'base')
  const pinned = git(links, 'rev-parse', 'HEAD')
  git(links, 'rm', '-q', 'vendor/blob.bin', 'vendor/text.txt', 'vendor/gone.bin')
  for (const path of ['vendor/blob.bin', 'vendor/text.txt', 'vendor/new']) git(links, 'update-index', '--add', '--cacheinfo', `160000,${pinned},${path}`)
  git(links, 'commit', '-q', '-m', 'turn two files into submodules and add a third')
  const after = git(links, 'rev-parse', 'HEAD')
  assert.match(git(links, 'ls-tree', after, 'vendor/blob.bin'), /^160000 commit /, 'the control failed: vendor/blob.bin is no gitlink at head')
  const LINKS = ['vendor/blob.bin', 'vendor/new', 'vendor/text.txt']
  const skipped = run(links, before, after, result([]))
  assert.equal(skipped.status, 1, 'a binary blob that became a gitlink passed unread')
  assert.deepEqual([...skipped.report.unaccounted].sort(), LINKS)
  assert.deepEqual([...skipped.report.expected].sort(), LINKS)
  assert.deepEqual(skipped.report.binary, ['vendor/gone.bin'])
  assert.equal(run(links, before, after, result(LINKS)).status, 0)
  const back = run(links, after, before, result([]))
  assert.deepEqual([...back.report.binary].sort(), ['vendor/blob.bin', 'vendor/gone.bin'], 'a gitlink that became a binary blob is not read from its head bytes')
  assert.deepEqual([...back.report.unaccounted].sort(), ['vendor/new', 'vendor/text.txt'])
  ok('a path that is a gitlink at head is text and required, even where base held a binary blob there; the base blob is read only for a path head no longer has')
}
{
  const first = result(['a.txt', 'gone.txt'])
  const followUp = result(['moved.txt', 'old.txt', 'src/new.txt'])
  const both = runAll(dir, base, head, first, followUp)
  assert.equal(both.status, 0, both.stderr)
  assert.deepEqual(both.report.unaccounted, [])
  assert.deepEqual(both.report.insufficient, [])
  assert.equal(run(dir, base, head, first).status, 1)
  assert.equal(run(dir, base, head, followUp).status, 1)
  assert.deepEqual([...runAll(dir, base, head, first, result(['moved.txt'])).report.unaccounted].sort(), ['old.txt', 'src/new.txt'])
  ok('several --result files are read as one: a follow-up that reads the paths the first left out completes it, and neither passes alone')

  const short = result(['a.txt', 'gone.txt', 'moved.txt'], ['old.txt'], ['src/new.txt'])
  assert.deepEqual([...run(dir, base, head, short).report.insufficient].sort(), ['old.txt', 'src/new.txt'])
  const completed = runAll(dir, base, head, short, result(['old.txt', 'src/new.txt']))
  assert.equal(completed.status, 0, 'a follow-up that reads the partial and unopened paths whole did not complete the first result')
  const half = runAll(dir, base, head, short, result(['old.txt']))
  assert.equal(half.status, 1)
  assert.deepEqual(half.report.insufficient, ['src/new.txt'])
  assert.deepEqual(half.report.unaccounted, [])
  ok('a path one result leaves partial or unopened is read once another result reads it whole, and stays insufficient until one does')

  const contradicted = result([...TEXT], [], ['a.txt'])
  const stillShort = runAll(dir, base, head, contradicted, result([], ['a.txt'], []))
  assert.equal(stillShort.status, 1, 'a path no result reads cleanly passed')
  assert.deepEqual(stillShort.report.insufficient, ['a.txt'])
  assert.equal(runAll(dir, base, head, contradicted, contradicted).status, 1, 'the same contradictory result given twice passed')
  assert.equal(runAll(dir, base, head, contradicted, result(['a.txt'])).status, 0)
  ok('a result that lists a path under read and under partial or unopened never reads it, however many results repeat that; a clean read in another result does')

  const invalid = runFiles(dir, base, head, [resultFile(result([...TEXT])), resultFile({ findings: [] })])
  assert.equal(invalid.status, 2, 'a schema-invalid second result did not fail the run')
  assert.equal(invalid.report, null)
  const absent = runFiles(dir, base, head, [resultFile(result([...TEXT])), join(TMP, 'absent.json')])
  assert.equal(absent.status, 2, 'a missing second result did not fail the run')
  ok('every --result must be readable and match the schema')
}
for (const [label, value] of [
  ['no coverage', { findings: [] }],
  ['an unknown key', { ...result([...TEXT]), extra: 1 }],
  ['a bad basis', { findings: [{ severity: 'high', confidence: 50, title: 't', file: 'a.txt', line: 1, detail: 'd', basis: 'guess' }], coverage: result().coverage }],
  ['a non-string path', result([1])],
  ['not JSON', '{nope'],
]) {
  const r = run(dir, base, head, value)
  assert.equal(r.status, 2, label)
  assert.equal(r.report, null, label)
}
assert.deepEqual(validateResult(result(['a'])), [])
assert.ok(FINDINGS_SCHEMA.properties.findings)
ok('a schema-invalid or unparseable result exits 2 with no report')
{
  const noResult = spawnSync(process.execPath, [SCRIPT, '--base', base, '--head', head, '--repo', dir], { encoding: 'utf8', env, input: JSON.stringify(result([...TEXT])) })
  assert.notEqual(noResult.status, 0)
  assert.equal(noResult.stdout, '')
  const missing = spawnSync(process.execPath, [SCRIPT, '--base', base, '--head', head, '--result', join(TMP, 'absent.json'), '--repo', dir], { encoding: 'utf8', env, input: JSON.stringify(result([...TEXT])) })
  assert.equal(missing.status, 2)
  ok('a missing --result, or a result file that is not there, fails even with a valid result on stdin')
}
{
  const bad = spawnSync(process.execPath, [SCRIPT, '--base', 'nope', '--head', head, '--result', join(TMP, 'result-0.json'), '--repo', dir], { encoding: 'utf8', env })
  assert.equal(bad.status, 2)
  ok('an unresolvable revision exits 2')
}

const [START, END] = ['<!-- flow-review-instruction:start -->', '<!-- flow-review-instruction:end -->']
const times = (text, needle) => text.split(needle).length - 1
const readerBlock = (text) => {
  if (times(text, START) !== 1 || times(text, END) !== 1) return null
  const from = text.indexOf(`${START}\n`) + START.length + 1
  const to = text.indexOf(`\n${END}`)
  return from > START.length && to >= from ? text.slice(from, to) : null
}
const reader = readFileSync(join(PLUGIN, 'claude', 'agents', 'reader.md'), 'utf8')
assert.equal(readerBlock(reader), REVIEW_INSTRUCTION, 'claude/agents/reader.md drifted from REVIEW_INSTRUCTION')
assert.notEqual(readerBlock(reader.replace('adversarial code reviewer', 'friendly code reviewer')), REVIEW_INSTRUCTION, 'a changed word passed')
assert.equal(readerBlock(reader.replace(START, '')), null, 'a missing start marker passed')
assert.equal(readerBlock(reader.replace(END, '')), null, 'a missing end marker passed')
assert.equal(readerBlock(`${reader}\n${START}\n${REVIEW_INSTRUCTION}\n${END}\n`), null, 'a duplicated block passed')
assert.equal(readerBlock(reader.replace(START, 'x').replace(END, START).replace(/^x$/m, END)), null, 'markers out of order passed')
ok('claude/agents/reader.md holds REVIEW_INSTRUCTION byte for byte')
