#!/usr/bin/env node
// Smoke for plugins/flow/scripts/install-agy.mjs, run from a copy of plugins/flow committed into a
// temporary repository, with HOME, --dest and --plugins-json all under a temporary directory, so it
// never reads or writes the real ~/.gemini or ~/.local/share.
//
// What it holds: a committed ref lands in <dest>/<version>-<sha12>/flow/ with its agy manifest;
// plugins.json keeps its other keys and entries and gains exactly one flow entry, which a re-run
// replaces; a version directory that exists is reused, never rewritten; HEAD with a dirty
// plugins/flow is refused and an explicit --ref is not; a ref without the agy manifest, a ref that
// holds a symlink, an unreadable plugins.json and a bad flag are refused, and so is a value flag
// whose value is another flag, as in `--dest --dry-run`; plugins.json is written through a
// symlink, one whose target does not exist yet included, and a symlink loop is refused with
// nothing written; `~` in a flag is the home directory; --dry-run writes nothing.
// Run: node test/flow/smoke-install-agy.mjs

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugins', 'flow')
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'flow-smoke-install-agy-')))
const env = {
  ...process.env, HOME: join(tmp, 'home'), XDG_CONFIG_HOME: join(tmp, 'home', '.config'),
  GIT_CONFIG_GLOBAL: join(tmp, 'none'), GIT_CONFIG_SYSTEM: join(tmp, 'none'),
  GIT_AUTHOR_NAME: 'flow smoke', GIT_AUTHOR_EMAIL: 'smoke@example.invalid',
  GIT_COMMITTER_NAME: 'flow smoke', GIT_COMMITTER_EMAIL: 'smoke@example.invalid',
}
mkdirSync(env.HOME)

let checks = 0
const ok = (line) => { checks += 1; console.log(`  ok: ${line}`) }

const repo = join(tmp, 'repo')
const flow = join(repo, 'plugins', 'flow')
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const committed = (sha, file) => execFileSync('git', ['-C', repo, 'show', `${sha}:${file}`], { env, encoding: 'utf8' })
const commit = (message) => { git('add', '-A'); git('commit', '-q', '-m', message); return git('rev-parse', 'HEAD') }
const dest = join(tmp, 'dest')
const pluginsJson = join(tmp, 'config', 'plugins.json')
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))

function install(...args) {
  const run = spawnSync(process.execPath, [join(flow, 'scripts', 'install-agy.mjs'), '--dest', dest, '--plugins-json', pluginsJson, ...args], {
    cwd: tmp, env, encoding: 'utf8',
  })
  const lines = run.stdout.split('\n').filter(Boolean)
  return { status: run.status, stderr: run.stderr, lines, result: lines.length === 1 ? JSON.parse(lines[0]) : null }
}
const succeeded = (run, what) => {
  assert.equal(run.status, 0, `${what}: exit ${run.status}, ${run.lines.join(' | ')} ${run.stderr}`)
  assert.equal(run.lines.length, 1, `${what}: not one result line`)
  assert.equal(run.result.ok, true, what)
  return run.result
}
const refused = (run, pattern, what) => {
  assert.equal(run.status, 1, `${what}: exit ${run.status}, ${run.lines.join(' | ')}`)
  assert.equal(run.lines.length, 1, `${what}: not one result line`)
  assert.equal(run.result.ok, false, what)
  assert.match(run.result.error, pattern, what)
}

try {
  mkdirSync(join(repo, 'plugins'), { recursive: true })
  git('init', '-q', '-b', 'main')
  cpSync(SOURCE, flow, { recursive: true })
  rmSync(join(flow, '.antigravity-plugin'), { recursive: true })
  const bare = commit('flow without an agy manifest')
  cpSync(join(SOURCE, '.antigravity-plugin'), join(flow, '.antigravity-plugin'), { recursive: true })
  const first = commit('flow with an agy manifest')
  const version = readJson(join(flow, '.antigravity-plugin', 'plugin.json')).version

  const UNRELATED = { path: '/elsewhere/plugins', include_only: ['writing', 'plans'] }
  const INHERITS = [{ path: '/shared/plugins.json', exclude: ['x'] }]
  mkdirSync(dirname(pluginsJson), { recursive: true })
  writeFileSync(pluginsJson, JSON.stringify({ inherits: INHERITS, entries: [UNRELATED] }, null, 2))

  {
    const result = succeeded(install(), 'a first install')
    const path = join(dest, `${version}-${first.slice(0, 12)}`)
    assert.deepEqual(result, { ok: true, ref: 'HEAD', sha: first, version, path, pluginsJson, replaced: [], alsoLoadsFlow: [], reused: false, dryRun: false })
    assert.deepEqual(readdirSync(path), ['flow'], 'the version directory holds flow alone')
    for (const file of ['.antigravity-plugin/plugin.json', 'hooks.json', 'hooks/scripts/agy-guard.mjs', 'charter/charter.md']) {
      assert.equal(readFileSync(join(path, 'flow', file), 'utf8'), committed(first, `plugins/flow/${file}`), file)
    }
    assert.deepEqual(readJson(pluginsJson), { inherits: INHERITS, entries: [UNRELATED, { path, include_only: ['flow'] }] })
    assert.deepEqual(readdirSync(dest), [`${version}-${first.slice(0, 12)}`], 'staging left behind')
    ok(`HEAD installs into <dest>/${version}-<sha12>/flow/ with its agy manifest, and plugins.json keeps inherits and the unrelated entry and gains one flow entry`)

    const inode = statSync(join(path, 'flow')).ino
    writeFileSync(join(path, 'flow', 'left-by-a-running-session'), 'x\n')
    assert.equal(succeeded(install('--dry-run'), 'a dry run of the same commit').reused, true)
    const repeat = succeeded(install(), 'the same commit again')
    assert.deepEqual(repeat, { ok: true, ref: 'HEAD', sha: first, version, path, pluginsJson, replaced: [path], alsoLoadsFlow: [], reused: true, dryRun: false })
    assert.equal(statSync(join(path, 'flow')).ino, inode, 'the same commit again replaced the version directory')
    assert.ok(existsSync(join(path, 'flow', 'left-by-a-running-session')), 'the same commit again rewrote the version directory')
    assert.deepEqual(readJson(pluginsJson).entries, [UNRELATED, { path, include_only: ['flow'] }])
    writeFileSync(pluginsJson, JSON.stringify({ inherits: INHERITS, entries: [UNRELATED] }, null, 2))
    assert.equal(succeeded(install(), 'the same commit with its entry gone').reused, true)
    assert.deepEqual(readJson(pluginsJson), { inherits: INHERITS, entries: [UNRELATED, { path, include_only: ['flow'] }] })
    rmSync(join(path, 'flow', 'left-by-a-running-session'))
    ok('installing the same commit again reuses its version directory untouched, says so, and only writes plugins.json, which keeps one flow entry')

    writeFileSync(join(flow, 'NOTICE'), `${readFileSync(join(flow, 'NOTICE'), 'utf8')}\nsmoke change\n`)
    refused(install(), /uncommitted changes/, 'HEAD with a modified file')
    refused(install('--ref', 'HEAD'), /uncommitted changes/, 'an explicit HEAD with a modified file')
    git('checkout', '--', 'plugins/flow/NOTICE')
    writeFileSync(join(flow, 'untracked.txt'), 'x\n')
    refused(install(), /uncommitted changes/, 'HEAD with an untracked file')
    rmSync(join(flow, 'untracked.txt'))
    writeFileSync(join(repo, 'outside.txt'), 'x\n')
    succeeded(install(), 'HEAD with a change outside plugins/flow')
    rmSync(join(repo, 'outside.txt'))
    assert.deepEqual(readJson(pluginsJson).entries, [UNRELATED, { path, include_only: ['flow'] }])
    ok('HEAD is refused while plugins/flow has a modified or untracked file, and not for a change elsewhere')

    writeFileSync(join(flow, 'NOTICE'), `${readFileSync(join(flow, 'NOTICE'), 'utf8')}\nsecond commit\n`)
    const second = commit('a second flow commit')
    writeFileSync(join(flow, 'NOTICE'), 'dirty\n')
    const dry = succeeded(install('--ref', second, '--dry-run'), 'a dry run')
    const next = join(dest, `${version}-${second.slice(0, 12)}`)
    assert.equal(dry.path, next)
    assert.equal(dry.reused, false)
    assert.deepEqual(dry.replaced, [path])
    assert.equal(existsSync(next), false, 'a dry run wrote the version directory')
    assert.deepEqual(readJson(pluginsJson).entries, [UNRELATED, { path, include_only: ['flow'] }], 'a dry run wrote plugins.json')
    ok('--dry-run reports the install and the entry it would replace, and writes nothing')

    const again = succeeded(install('--ref', second), 'an explicit ref with a dirty tree')
    assert.equal(again.sha, second)
    assert.deepEqual(again.replaced, [path])
    assert.deepEqual(readJson(pluginsJson), { inherits: INHERITS, entries: [UNRELATED, { path: next, include_only: ['flow'] }] })
    assert.match(readFileSync(join(next, 'flow', 'NOTICE'), 'utf8'), /second commit\n$/, 'the install is the commit, not the dirty file')
    assert.ok(existsSync(path), 'the replaced version directory was removed')
    git('checkout', '--', 'plugins/flow/NOTICE')
    ok('an explicit --ref installs that commit despite a dirty tree, and replaces the earlier flow entry while its directory stays')

    symlinkSync('/etc/hostname', join(flow, 'docs-link'))
    const linked = commit('a flow commit that holds a symlink')
    const before = readFileSync(pluginsJson, 'utf8')
    refused(install('--ref', linked), /holds a symlink \(plugins\/flow\/docs-link\)/, 'a commit that holds a symlink')
    assert.deepEqual(readdirSync(dest).sort(), [`${version}-${first.slice(0, 12)}`, `${version}-${second.slice(0, 12)}`].sort(), 'a refused install left a version directory or staging behind')
    assert.equal(readFileSync(pluginsJson, 'utf8'), before, 'a refused install wrote plugins.json')
    rmSync(join(flow, 'docs-link'))
    commit('drop the symlink')
    ok('a commit whose plugins/flow holds a symlink is refused, with staging removed and plugins.json as it was')
  }

  {
    const real = join(tmp, 'dotfiles', 'plugins.json')
    mkdirSync(dirname(real), { recursive: true })
    writeFileSync(real, readFileSync(pluginsJson, 'utf8'))
    rmSync(pluginsJson)
    symlinkSync(real, pluginsJson)
    const result = succeeded(install(), 'a plugins.json that is a symlink')
    assert.ok(lstatSync(pluginsJson).isSymbolicLink(), 'the install replaced the plugins.json symlink with a file')
    assert.deepEqual(readJson(real).entries, [UNRELATED, { path: result.path, include_only: ['flow'] }], 'the install did not write through the symlink')
    assert.deepEqual(readdirSync(dirname(real)), ['plugins.json'], 'a temporary file was left beside the real plugins.json')
    rmSync(pluginsJson)
    writeFileSync(pluginsJson, readFileSync(real, 'utf8'))
    ok('a plugins.json that is a symlink stays one, and the file it names gets the entry')

    // T3 keeps a private agy home, and its plugins.json is a link to the user's own, which may not
    // exist yet on a machine where agy has never run outside T3.
    const shared = join(tmp, 'gemini', 'config', 'plugins.json')
    const privateHome = join(tmp, 't3-agy-home', 'config')
    mkdirSync(privateHome, { recursive: true })
    for (const [what, target] of [['an absolute', shared], ['a relative', join('..', '..', 'gemini', 'config', 'plugins.json')]]) {
      const link = join(privateHome, 'plugins.json')
      symlinkSync(target, link)
      assert.equal(existsSync(link), false, 'the control failed: the link does not dangle')
      const dangling = succeeded(install('--plugins-json', link), `a plugins.json that is ${what} dangling symlink`)
      assert.ok(lstatSync(link).isSymbolicLink(), `the install replaced ${what} dangling plugins.json symlink with a file`)
      assert.deepEqual(readJson(shared), { entries: [{ path: dangling.path, include_only: ['flow'] }] }, `the install did not write the target of ${what} dangling symlink`)
      assert.deepEqual(readdirSync(dirname(shared)), ['plugins.json'], 'a temporary file was left beside the target')
      assert.deepEqual(readdirSync(privateHome), ['plugins.json'], 'a temporary file was left beside the link')
      assert.equal(succeeded(install('--plugins-json', link), 'the same link once its target exists').pluginsJson, link)
      assert.deepEqual(readJson(shared).entries, [{ path: dangling.path, include_only: ['flow'] }])
      rmSync(link)
      rmSync(join(tmp, 'gemini'), { recursive: true })
    }
    const hop = join(privateHome, 'hop.json')
    symlinkSync(shared, hop)
    symlinkSync('hop.json', join(privateHome, 'plugins.json'))
    succeeded(install('--plugins-json', join(privateHome, 'plugins.json')), 'a plugins.json that links to a dangling link')
    assert.ok(lstatSync(join(privateHome, 'plugins.json')).isSymbolicLink() && lstatSync(hop).isSymbolicLink() && existsSync(shared), 'a chain of links was not written through to its end')
    rmSync(join(privateHome, 'plugins.json'))
    rmSync(hop)
    ok('a plugins.json that is a dangling symlink, absolute, relative or two links long, stays a link, and the file it names is created with its parent directory')

    const loopDest = join(tmp, 'loop-dest')
    symlinkSync('b.json', join(privateHome, 'a.json'))
    symlinkSync('a.json', join(privateHome, 'b.json'))
    for (const args of [[], ['--dry-run']]) {
      refused(install('--dest', loopDest, '--plugins-json', join(privateHome, 'a.json'), ...args), /symlink loop.*nothing was written/, `a plugins.json symlink loop ${args.join(' ')}`)
    }
    assert.equal(existsSync(loopDest), false, 'an install refused for a symlink loop wrote its version directory')
    assert.deepEqual(readdirSync(privateHome).sort(), ['a.json', 'b.json'], 'an install refused for a symlink loop wrote beside the links')
    ok('a plugins.json that is a symlink loop is refused before anything is written')

    const home = succeeded(install('--dest', '~/agy-dest', '--plugins-json', '~/agy-config/plugins.json'), 'flags that start with ~')
    assert.equal(home.path, join(env.HOME, 'agy-dest', basename(result.path)))
    assert.equal(home.pluginsJson, join(env.HOME, 'agy-config', 'plugins.json'))
    assert.ok(existsSync(join(home.path, 'flow', 'hooks.json')), '--dest ~/... did not install under HOME')
    assert.deepEqual(readJson(home.pluginsJson), { entries: [{ path: home.path, include_only: ['flow'] }] })
    assert.equal(existsSync(join(tmp, '~')), false, 'a ~ flag made a directory named ~')
    ok('a leading ~ in --dest and --plugins-json is the home directory')
  }

  refused(install('--ref', bare), /no readable plugins\/flow\/\.antigravity-plugin\/plugin\.json/, 'a commit without the agy manifest')
  refused(install('--ref', 'no-such-ref'), /no-such-ref|unknown revision|Needed a single revision/, 'an unknown ref')
  ok('a commit without the agy manifest and an unknown ref are refused')

  {
    const before = readFileSync(pluginsJson, 'utf8')
    const foreign = { path: join(tmp, 'checkout', 'plugins'), include_only: ['flow', 'writing'] }
    writeFileSync(pluginsJson, JSON.stringify({ ...JSON.parse(before), entries: [...JSON.parse(before).entries, foreign] }))
    const result = succeeded(install(), 'another entry that loads flow')
    assert.deepEqual(result.alsoLoadsFlow, [foreign.path])
    assert.deepEqual(readJson(pluginsJson).entries.slice(0, 2), [UNRELATED, foreign], 'a foreign flow entry was dropped')
    ok('another entry that loads flow is kept and reported under alsoLoadsFlow')

    const scanned = { path: join(repo, 'plugins') }
    const excluded = { path: join(repo, 'plugins'), exclude: ['flow'] }
    const both = { path: join(tmp, 'checkout', 'plugins'), include_only: ['flow', 'writing'], exclude: ['flow'] }
    writeFileSync(pluginsJson, JSON.stringify({ entries: [UNRELATED, scanned, excluded, both] }))
    assert.deepEqual(succeeded(install(), 'entries that exclude flow').alsoLoadsFlow, [scanned.path])
    writeFileSync(pluginsJson, before)
    ok('an entry whose exclude names flow is not reported under alsoLoadsFlow, and the same folder without the exclude is')

    writeFileSync(pluginsJson, '{ not json')
    refused(install(), /cannot be read as JSON/, 'a malformed plugins.json')
    assert.equal(readFileSync(pluginsJson, 'utf8'), '{ not json', 'a malformed plugins.json was overwritten')
    writeFileSync(pluginsJson, '{"entries": {}}')
    refused(install(), /entries array/, 'entries that is not an array')
    rmSync(pluginsJson)
    const fresh = succeeded(install(), 'no plugins.json')
    assert.deepEqual(readJson(pluginsJson), { entries: [{ path: fresh.path, include_only: ['flow'] }] })
    ok('an unreadable plugins.json is refused and left as it was, and a missing one is created with the flow entry alone')
  }

  for (const args of [['--bogus'], ['--ref'], ['--dest', '']]) {
    const run = install(...args)
    assert.equal(run.status, 2, `${args.join(' ')}: exit ${run.status}`)
    assert.match(run.stderr, /^usage: install-agy\.mjs/)
  }
  {
    const before = readFileSync(pluginsJson, 'utf8')
    const versions = readdirSync(dest).sort()
    for (const args of [['--dest', '--dry-run'], ['--ref', '--dry-run'], ['--plugins-json', '--dry-run'], ['--dest', '--ref', 'HEAD'], ['--dry-run', '--dest', '--dry-run'], ['--ref', 'HEAD', '--dest', '--plugins-json']]) {
      const run = install(...args)
      assert.equal(run.status, 2, `${args.join(' ')}: exit ${run.status}, ${run.lines.join(' | ')}`)
      assert.match(run.stderr, /^usage: install-agy\.mjs/, args.join(' '))
      assert.deepEqual(run.lines, [], `${args.join(' ')}: a usage error printed a result`)
    }
    assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith('-')), [], 'a flag was taken as a directory to install into')
    assert.equal(readFileSync(pluginsJson, 'utf8'), before, 'a usage error wrote plugins.json')
    assert.deepEqual(readdirSync(dest).sort(), versions, 'a usage error wrote a version directory')
    ok('a value flag whose value is missing or is another flag is a usage error that writes nothing, so `--dest --dry-run`, which the child guard reads as a dry run, never installs')
  }
  assert.equal(existsSync(join(env.HOME, '.gemini')) || existsSync(join(env.HOME, '.local')), false, 'the installer wrote to its default paths under HOME')
  ok('a bad flag exits 2 with the usage line, and nothing was written to the default ~/.gemini or ~/.local')
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log(`\ninstall-agy: ALL PASS (${checks} checks)`)
