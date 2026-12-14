#!/usr/bin/env node
// Smoke for lib/review-contract.mjs and scripts/review-check.mjs, run as a child process against
// real temp git repos. It covers a clean pass, missed paths, an all-`unopened` and a `partial`-only
// result (both insufficient), binary files set apart by their bytes whatever any attributes file
// says, a file that became a gitlink (required as text, whatever its base bytes were), a head
// behind a replace ref, a submodule set to `ignore = all`, a rename (old and new path both
// expected), a deletion, several result files read as one, a result written for another range, a
// schema-invalid result and a run with no --result (stdin is never read). It also holds the marked
// block in claude/agents/reader.md byte for byte to REVIEW_INSTRUCTION.
//
// Run: node test/flow/smoke-review-check.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FINDINGS_SCHEMA, REVIEW_INSTRUCTION, validateConformance, validateResult } from '../../plugins/flow/lib/review-contract.mjs'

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
function runFiles(dir, base, head, files, extra = {}, flags = []) {
  const child = spawnSync(process.execPath, [SCRIPT, '--base', base, '--head', head, ...files.flatMap((file) => ['--result', file]), '--repo', dir, ...flags], { encoding: 'utf8', env: { ...env, ...extra }, input: 'ignored stdin' })
  let report = null
  try { report = JSON.parse(child.stdout) } catch {}
  return { status: child.status, report, stderr: child.stderr }
}
// A result names the range it was written for. A case that is not about that stamps the range it
// asks about onto its result; one that is writes its own `base` and `head` and goes to runFiles.
const pinned = (dir, base, head, value) => (typeof value === 'string' ? value : { base: git(dir, 'rev-parse', base), head: git(dir, 'rev-parse', head), ...value })
const run = (dir, base, head, value, extra) => runFiles(dir, base, head, [resultFile(pinned(dir, base, head, value))], extra)
const runAll = (dir, base, head, ...values) => runFiles(dir, base, head, values.map((value) => resultFile(pinned(dir, base, head, value))))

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
  const section = '## Acceptance Criteria\r\n\r\n- [ ] Keep the original.  \r\n  - evidence: retry\r\n- [x] Report failure.\r\n'
  const digest = (text) => createHash('sha256').update(text).digest('hex')
  const acDigest = digest(section)
  const issue = resultFile(`Why\r\n${section}## Notes\r\n- [ ] later`)
  const full = resultFile({ base, head, ...result(TEXT) })
  const criteria = [
    { id: 'AC1', verdict: 'met', evidence: 'retry preserves bytes in retry_test' },
    { id: 'AC2', verdict: 'met', evidence: 'retry_test observes exit 1' },
  ]
  const decision = { source: 'ADR 7 §2', obligation: 'atomic replacement', verdict: 'met', evidence: 'save:18 renames on success' }
  const spec = { base, head, acDigest, criteria, decisions: [decision] }
  const flags = ['--issue', issue, '--ac-digest', acDigest, '--conformance', resultFile(spec)]
  const check = (args, files = [full]) => runFiles(dir, base, head, files, {}, args)
  const review = (over) => check([...flags.slice(0, -1), resultFile({ ...spec, ...over })])
  const clean = check(flags)
  assert.equal(clean.status, 0, clean.stderr)
  assert.deepEqual(clean.report.conformance.expected, ['AC1', 'AC2'])
  assert.deepEqual(clean.report.conformance.attention, [])
  assert.equal(review({ decisions: [] }).status, 0)
  for (const [key, rows, gap] of [
    ['missing', criteria.slice(0, 1), 'AC2'],
    ['duplicate', [...criteria, criteria[0]], 'AC1'],
    ['unexpected', [...criteria, { ...criteria[0], id: 'AC3' }], 'AC3'],
  ]) {
    const r = review({ criteria: rows })
    assert.equal(r.status, 1, key)
    assert.deepEqual(r.report.conformance[key], [gap])
    assert.equal(r.report.ok, false)
  }
  for (const verdict of ['missing', 'violated', 'partial', 'unverified', 'out-of-scope']) {
    const r = review({ criteria: [criteria[0], { ...criteria[1], verdict }], decisions: [{ ...decision, verdict }] })
    assert.equal(r.status, 0, 'a complete report can still demand triage')
    assert.deepEqual(r.report.conformance.attention, [{ id: 'AC2', verdict }, { id: 'ADR 7 §2', verdict }])
  }
  const short = resultFile({ base, head, ...result(TEXT.slice(1)) })
  assert.equal(check(flags, [short]).status, 1)
  assert.equal(check(flags, [short, full]).status, 0)
  assert.equal(check(flags, []).status, 2)
  assert.equal(check([], [flags.at(-1)]).status, 2)
  for (const bad of [
    { base: head }, { head: base }, { acDigest: '0'.repeat(64) }, { decisions: null }, { coverage: {} },
    { decisions: [{ ...decision, source: ' ' }] }, { decisions: [{ ...decision, obligation: '' }] },
    { criteria: [{ ...criteria[0], evidence: ' ' }] }, { criteria: [{ ...criteria[0], verdict: 'green' }] },
  ]) assert.equal(review(bad).status, 2, JSON.stringify(bad))
  for (const args of [flags.slice(0, 4), flags.slice(2), flags.slice(4), [...flags, ...flags.slice(4)],
    ['--issue', resultFile(section.trim()), ...flags.slice(2)], ['--issue', resultFile(''), ...flags.slice(2)]]) {
    assert.equal(check(args).status, 2, JSON.stringify(args))
  }
  for (const body of ['## Acceptance Criteria\nplain text', section + '- skipped', section + '- [ ]   ']) {
    assert.equal(check(['--issue', resultFile(body), '--ac-digest', digest(body), '--conformance', resultFile({ ...spec, acDigest: digest(body) })]).status, 2)
  }
  ok('issue review checks the original digest, exact criterion coverage and decision evidence separately from file coverage')
}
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
  const swapped = repo('replace-refs')
  put(swapped, 'src/guard.mjs', 'export const a = 1\n')
  const before = commit(swapped, 'base')
  put(swapped, 'src/guard.mjs', 'export const a = 2\n')
  put(swapped, 'src/new.mjs', 'export const b = 1\n')
  const after = commit(swapped, 'change')
  const SOURCE = ['src/guard.mjs', 'src/new.mjs']
  const numstat = (extra = {}) => execFileSync('git', ['-C', swapped, 'diff', '--numstat', before, after], { encoding: 'utf8', env: { ...env, ...extra } })
  assert.notEqual(numstat(), '')

  git(swapped, 'replace', after, before)
  assert.equal(numstat(), '', 'the control failed: git itself still sees a diff once head is replaced by base')
  const skipped = run(swapped, before, after, result([]))
  assert.equal(skipped.status, 1, 'a head replaced by its base passed with nothing read')
  assert.deepEqual([...skipped.report.unaccounted].sort(), SOURCE)
  assert.deepEqual([...skipped.report.expected].sort(), SOURCE)
  assert.equal(run(swapped, before, after, result(SOURCE)).status, 0)
  git(swapped, 'replace', '-d', after)

  const elsewhere = { GIT_REPLACE_REF_BASE: 'refs/elsewhere/' }
  git(swapped, 'update-ref', `refs/elsewhere/${after}`, before)
  assert.notEqual(numstat(), '')
  assert.equal(numstat(elsewhere), '', 'the control failed: git itself ignores a replace ref under GIT_REPLACE_REF_BASE')
  const based = run(swapped, before, after, result([]), elsewhere)
  assert.equal(based.status, 1, 'a head replaced under another replace ref base passed with nothing read')
  assert.deepEqual([...based.report.unaccounted].sort(), SOURCE)
  git(swapped, 'update-ref', '-d', `refs/elsewhere/${after}`)

  const blobAt = (revision) => git(swapped, 'rev-parse', `${revision}:src/guard.mjs`)
  git(swapped, 'replace', blobAt(after), blobAt(before))
  assert.doesNotMatch(numstat(), /guard\.mjs/, 'the control failed: git itself still sees the file once its head blob is replaced')
  assert.deepEqual([...run(swapped, before, after, result([])).report.unaccounted].sort(), SOURCE)
  ok('a replace ref changes nothing: with head replaced by base, under refs/replace/ or under GIT_REPLACE_REF_BASE, or with one blob replaced, the real paths are still required')
}
{
  const subs = repo('ignored-submodules')
  put(subs, 'keep.txt', 'keep\n')
  const one = commit(subs, 'one')
  const link = (path, to) => git(subs, 'update-index', '--add', '--cacheinfo', `160000,${to},${path}`)
  put(subs, '.gitmodules', '[submodule "vendor/quiet"]\n\tpath = vendor/quiet\n\turl = ./quiet.git\n\tignore = all\n[submodule "vendor/local"]\n\tpath = vendor/local\n\turl = ./local.git\n')
  git(subs, 'add', '.gitmodules')
  for (const path of ['vendor/quiet', 'vendor/local', 'vendor/loud']) link(path, one)
  git(subs, 'commit', '-q', '-m', 'register the submodules')
  const before = git(subs, 'rev-parse', 'HEAD')
  for (const path of ['vendor/quiet', 'vendor/local', 'vendor/loud']) link(path, before)
  git(subs, 'commit', '-q', '-m', 'move each submodule to another commit')
  const after = git(subs, 'rev-parse', 'HEAD')
  const LINKS = ['vendor/local', 'vendor/loud', 'vendor/quiet']
  const listed = () => git(subs, 'diff', '--numstat', before, after).split('\n').map((row) => row.split('\t')[2]).filter(Boolean).sort()

  assert.deepEqual(listed(), ['vendor/local', 'vendor/loud'], 'the control failed: git itself lists the gitlink of a submodule whose .gitmodules entry says ignore = all')
  const inModules = run(subs, before, after, result([]))
  assert.equal(inModules.status, 1, 'a submodule set to ignore = all in .gitmodules passed unread')
  assert.deepEqual([...inModules.report.unaccounted].sort(), LINKS)

  git(subs, 'config', 'submodule.vendor/local.ignore', 'all')
  assert.deepEqual(listed(), ['vendor/loud'], 'the control failed: git itself lists the gitlink of a submodule whose local config says ignore = all')
  assert.deepEqual([...run(subs, before, after, result([])).report.unaccounted].sort(), LINKS)

  git(subs, 'config', 'diff.ignoreSubmodules', 'all')
  assert.deepEqual(listed(), [], 'the control failed: git itself lists a gitlink under diff.ignoreSubmodules = all')
  const everywhere = run(subs, before, after, result([]))
  assert.equal(everywhere.status, 1, 'a diff that is all submodules passed unread under diff.ignoreSubmodules = all')
  assert.deepEqual([...everywhere.report.unaccounted].sort(), LINKS)
  assert.deepEqual([...everywhere.report.expected].sort(), LINKS)
  assert.equal(run(subs, before, after, result(LINKS)).status, 0)
  ok('a submodule whose recorded commit moved is required whatever says to ignore it: ignore = all in .gitmodules, in the local config, or diff.ignoreSubmodules')
}
{
  const ranges = repo('ranges')
  put(ranges, 'a.txt', 'one\n')
  const first = commit(ranges, 'first')
  put(ranges, 'a.txt', 'two\n')
  const second = commit(ranges, 'second')
  put(ranges, 'a.txt', 'three\n')
  const third = commit(ranges, 'third')
  const forRange = (from, to) => ({ base: from, head: to, ...result(['a.txt']) })
  const written = resultFile(forRange(first, second))
  assert.equal(runFiles(ranges, first, second, [written]).status, 0)
  assert.equal(runFiles(ranges, first.slice(0, 12), second.slice(0, 12), [written]).status, 0, 'a range named by short SHAs refused the result written for it')
  for (const [what, from, to] of [['another head', first, third], ['another base', second, third], ['the range reversed', second, first], ['another head named by its branch', first, 'main']]) {
    const reused = runFiles(ranges, from, to, [written])
    assert.equal(reused.status, 2, `a result written for first..second passed for ${what}`)
    assert.equal(reused.report, null, what)
    assert.ok(reused.stderr.includes(`${first}..${second}`) && reused.stderr.includes(written), `${what}: the refusal does not name the file and the range it was written for: ${reused.stderr}`)
  }
  const mixed = runFiles(ranges, first, third, [resultFile(forRange(first, third)), written])
  assert.equal(mixed.status, 2, 'a second result written for another range did not fail the run')
  assert.equal(runFiles(ranges, first, third, [resultFile(forRange(first, third)), resultFile(forRange(first, third))]).status, 0)
  for (const [what, value, from = first, to = second] of [
    ['no base', { head: second, ...result(['a.txt']) }], ['no head', { base: first, ...result(['a.txt']) }], ['a head that is no string', { ...forRange(first, second), head: 7 }],
    ['a short head', forRange(first, second.slice(0, 12))], ['a short base', forRange(first.slice(0, 12), second)], ['an upper-case head', forRange(first, second.toUpperCase())],
    ['a head named by its branch', forRange(second, 'main'), second, third],
  ]) {
    const refused = runFiles(ranges, from, to, [resultFile(value)])
    assert.equal(refused.status, 2, `a result with ${what} passed`)
    assert.equal(refused.report, null, what)
  }
  ok('a result names the range it was written for by full SHA: the same file passes for that range and is refused for another head, another base or the reverse, and a result with no base or head, or a short or symbolic one, is refused')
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

  const whole = resultFile(pinned(dir, base, head, result([...TEXT])))
  assert.equal(runFiles(dir, base, head, [whole]).status, 0)
  const invalid = runFiles(dir, base, head, [whole, resultFile({ findings: [] })])
  assert.equal(invalid.status, 2, 'a schema-invalid second result did not fail the run')
  assert.equal(invalid.report, null)
  const absent = runFiles(dir, base, head, [whole, join(TMP, 'absent.json')])
  assert.equal(absent.status, 2, 'a missing second result did not fail the run')
  ok('every --result must be readable and match the schema')
}
const finding = (over = {}) => ({
  severity: 'high',
  in_scope: true,
  title: 't',
  file: 'a.txt',
  line: 1,
  obligation: 'CLI export preserves existing files on invalid input',
  trigger: 'A stock CLI user retries an export with a bad filter and an existing output path',
  impact: 'The CLI truncates the previous export before rejecting the filter. Recovery requires a backup.',
  basis: 'reproduced',
  probe: { command: 'node .flow-scratch/repro.mjs', observed: 'exited 1: boom' },
  ...over,
})

{
  const f1 = finding()
  const f2 = finding({
    severity: 'medium',
    in_scope: false,
    basis: 'code-path',
    probe: { command: '', observed: 'static invariant only; no runtime entry point' },
  })
  const f3 = finding({
    severity: 'low',
    in_scope: true,
    basis: 'grounded-unresolved',
    probe: { command: 'node .flow-scratch/race.mjs', observed: 'ran 50x without triggering race; needs injected delay' },
  })
  const single = run(dir, base, head, { findings: [f1, f2], coverage: result([...TEXT]).coverage })
  assert.equal(single.status, 0, single.stderr)
  assert.deepEqual(single.report.findings, {
    total: 2,
    in_scope: 1,
    out_of_scope: 1,
    probed: 1,
    by_basis: { reproduced: 1, 'code-path': 1, 'grounded-unresolved': 0 },
    by_severity: { critical: 0, high: 1, medium: 1, low: 0 },
  })
  const combined = runAll(
    dir,
    base,
    head,
    { findings: [f1, f2], coverage: result(['a.txt', 'gone.txt']).coverage },
    { findings: [f3], coverage: result(['moved.txt', 'old.txt', 'src/new.txt']).coverage },
  )
  assert.equal(combined.status, 0, combined.stderr)
  assert.deepEqual(combined.report.findings, {
    total: 3,
    in_scope: 2,
    out_of_scope: 1,
    probed: 2,
    by_basis: { reproduced: 1, 'code-path': 1, 'grounded-unresolved': 1 },
    by_severity: { critical: 0, high: 1, medium: 1, low: 1 },
  })
  ok('valid findings pass and report total, in_scope, out_of_scope, probed, by_basis and by_severity across results')
}
for (const [label, value] of [
  ['no coverage', { findings: [] }],
  ['an unknown key', { ...result([...TEXT]), extra: 1 }],
  ['obsolete confidence', { findings: [finding({ confidence: 99 })], coverage: result([...TEXT]).coverage }],
  ...['obligation', 'trigger', 'impact'].flatMap((key) =>
    [undefined, '  ', 7].map((value) => [`bad ${key}: ${value}`, { findings: [finding({ [key]: value })], coverage: result([...TEXT]).coverage }])),
  ['a bad basis', { findings: [finding({ basis: 'guess' })], coverage: result([...TEXT]).coverage }],
  ['missing in_scope', { findings: [(() => { const { in_scope: _, ...rest } = finding(); return rest })()], coverage: result([...TEXT]).coverage }],
  ['non-boolean in_scope', { findings: [finding({ in_scope: 'yes' })], coverage: result([...TEXT]).coverage }],
  ['missing probe', { findings: [(() => { const { probe: _, ...rest } = finding(); return rest })()], coverage: result([...TEXT]).coverage }],
  ['unknown key in probe', { findings: [finding({ probe: { command: 'x', observed: 'y', extra: 1 } })], coverage: result([...TEXT]).coverage }],
  ['reproduced with empty probe.command', { findings: [finding({ basis: 'reproduced', probe: { command: '', observed: 'saw it' } })], coverage: result([...TEXT]).coverage }],
  ['reproduced with whitespace probe.command', { findings: [finding({ basis: 'reproduced', probe: { command: '   ', observed: 'saw it' } })], coverage: result([...TEXT]).coverage }],
  ['empty probe.observed on code-path', { findings: [finding({ basis: 'code-path', probe: { command: '', observed: '' } })], coverage: result([...TEXT]).coverage }],
  ['whitespace probe.observed on grounded-unresolved', { findings: [finding({ basis: 'grounded-unresolved', probe: { command: 'cmd', observed: ' \n ' } })], coverage: result([...TEXT]).coverage }],
  ['a non-string path', result([1])],
  ['not JSON', '{nope'],
]) {
  const r = run(dir, base, head, value)
  assert.equal(r.status, 2, label)
  assert.equal(r.report, null, label)
}
assert.deepEqual(validateResult({ base, head, ...result(['a']) }), [])
assert.deepEqual(validateResult(result(['a'])), ['$: missing base', '$: missing head'])
assert.ok(FINDINGS_SCHEMA.properties.findings)
ok('a schema-invalid, probe-invalid, or unparseable result exits 2 with no report')
{
  const noResult = spawnSync(process.execPath, [SCRIPT, '--base', base, '--head', head, '--repo', dir], { encoding: 'utf8', env, input: JSON.stringify(pinned(dir, base, head, result([...TEXT]))) })
  assert.notEqual(noResult.status, 0)
  assert.equal(noResult.stdout, '')
  const missing = spawnSync(process.execPath, [SCRIPT, '--base', base, '--head', head, '--result', join(TMP, 'absent.json'), '--repo', dir], { encoding: 'utf8', env, input: JSON.stringify(pinned(dir, base, head, result([...TEXT]))) })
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

const delegate = readFileSync(join(PLUGIN, 'skills', 'delegate', 'SKILL.md'), 'utf8')
assert.match(delegate, /\]\(review\.md\)/, 'delegate must link to the review instructions')
const review = readFileSync(join(PLUGIN, 'skills', 'delegate', 'review.md'), 'utf8')
const example = JSON.parse(review.split('```json\n').at(-1).split('```')[0])
assert.deepEqual(validateResult(example), [])
assert.deepEqual(Object.keys(example.findings[0]).sort(), [...FINDINGS_SCHEMA.properties.findings.items.required].sort())
ok('the delegated review example matches the checked result format')

const conformance = readFileSync(join(PLUGIN, 'skills', 'delegate', 'conformance.md'), 'utf8')
assert.deepEqual(validateConformance(JSON.parse(conformance.split('```json\n')[1].split('```')[0])), [])
ok('the conformance example matches the independent result format')
