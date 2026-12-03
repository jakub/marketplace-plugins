#!/usr/bin/env node
// Smoke for scripts/codex-trust.mjs, run as a child process the way an operator runs it.
//
// Every Codex here lives in a disposable CODEX_HOME under one temp directory, never ~/.codex: each
// child this smoke starts is checked to carry a CODEX_HOME inside that directory. There are two
// kinds of world, and the shared cases run against both:
//   - fake: a `codex` first on PATH that answers the App Server methods the script uses the way
//     codex-cli 0.173.0 answered them on 2026-12-02 (a split currentHash, trust read from
//     hooks.state, a table-by-table upsert, an expectedVersion check). It always runs, records
//     every message it is sent, and takes fault knobs from <home>/fake.json.
//   - live: the real codex on PATH, with a copy of this checkout's flow and a lookalike plugin
//     installed from a local marketplace through marketplace/add and plugin/install. No model
//     turn, sign-in or network is involved. It runs when codex answers initialize in a fresh
//     home; otherwise the last line says the live cases were skipped and why.
// So a Codex release that changes what the script depends on fails the live cases, and the fake
// stays honest because the same assertions hold on both.
//
// The script also runs from a copy laid out as install-agy.mjs writes one, which sits in no plugin
// cache and no marketplace repository: both worlds list and write through it.
//
// Run: node test/flow/smoke-codex-trust.mjs

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, appendFileSync, chmodSync, constants, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PLUGIN = join(REPO, 'plugins', 'flow')
const SCRIPT = join(PLUGIN, 'scripts', 'codex-trust.mjs')
const MARKET = JSON.parse(readFileSync(join(REPO, '.claude-plugin', 'marketplace.json'), 'utf8')).name
const PLUGIN_ID = `flow@${MARKET}`
const DECOY_ID = `decoy@${MARKET}`
const OWN_HOOKS = readFileSync(join(PLUGIN, 'hooks', 'codex.json'))
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'flow-smoke-codex-trust-')))
delete process.env.T3CODE_THREAD_ID
delete process.env.CODEX_HOME
const AGY_COPY = join(tmp, 'agy-home', '.local', 'share', 'flow', 'agy', `${JSON.parse(readFileSync(join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8')).version}-0123456789ab`, 'flow')
cpSync(PLUGIN, AGY_COPY, { recursive: true })
const AGY_SCRIPT = join(AGY_COPY, 'scripts', 'codex-trust.mjs')

let checks = 0
const ok = (line) => { checks++; console.log(`  ok: ${line}`) }
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const snake = (event) => event.replace(/[A-Z]/g, (c, at) => `${at ? '_' : ''}${c.toLowerCase()}`)
const byKey = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

function handlersOf(bytes, pluginId, root) {
  const out = []
  for (const [event, groups] of Object.entries(JSON.parse(bytes).hooks)) {
    groups.forEach((group, g) => group.hooks.forEach((handler, h) => {
      out.push({ key: `${pluginId}:hooks/codex.json:${snake(event)}:${g}:${h}`, command: handler.command.replaceAll('${PLUGIN_ROOT}', root) })
    }))
  }
  return out.sort((a, b) => byKey(a.key, b.key))
}
const HANDLERS = handlersOf(OWN_HOOKS, PLUGIN_ID, '').length

function treeDigest(root) {
  const entries = [['', 'dir', null]]
  const walk = (dir, rel) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (entry.isDirectory()) {
        entries.push([path, 'dir', null])
        walk(join(dir, entry.name), path)
      } else entries.push([path, 'file', sha256(readFileSync(join(dir, entry.name)))])
    }
  }
  walk(root, '')
  entries.sort(([a], [b]) => byKey(a, b))
  return sha256(JSON.stringify(entries))
}
const digestOf = (out) => sha256(JSON.stringify({
  pluginId: out.pluginId, root: out.pluginRoot, tree: treeDigest(out.pluginRoot), keys: out.keys.map(({ key, command, currentHash }) => [key, command, currentHash]),
}))

function trust(args, world, { script = SCRIPT, env = {} } = {}) {
  const childEnv = { ...process.env, ...world.env, ...env }
  assert.ok(childEnv.CODEX_HOME?.startsWith(`${tmp}/`), 'a child was about to run outside the temp CODEX_HOME')
  const run = spawnSync(process.execPath, [script, ...args], { cwd: tmp, encoding: 'utf8', timeout: 180_000, env: childEnv })
  const lines = run.stdout.split('\n').filter(Boolean)
  assert.equal(lines.length, 1, `codex-trust.mjs ${args.join(' ')} printed ${JSON.stringify(run.stdout)} ${run.stderr}`)
  const out = JSON.parse(lines[0])
  assert.equal(run.status, out.ok && out.trusted ? 0 : 1, `codex-trust.mjs ${args.join(' ')} exited ${run.status} on ${lines[0]}`)
  return out
}
const refused = (out, kind, what) => {
  assert.deepEqual([out.ok, out.error?.kind], [false, kind], `${what}: ${JSON.stringify(out)}`)
  return out.error
}
const halves = (key) => {
  const [trusted_hash, trusted_content_hash] = key.currentHash.split('/')
  return { trusted_hash, trusted_content_hash }
}

function fakeCodex() {
  const fs = require('node:fs')
  const path = require('node:path')
  const crypto = require('node:crypto')
  const home = process.env.CODEX_HOME
  if (process.argv[2] !== 'app-server' || process.argv[3] !== '--stdio') {
    process.stderr.write('fake codex: unexpected argv\n')
    process.exit(2)
  }
  const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
  const knobs = () => JSON.parse(fs.readFileSync(`${home}/fake.json`, 'utf8'))
  if (knobs().die) process.exit(3)
  const configFile = `${home}/config.toml`
  const store = `${home}/config.json`
  const config = () => JSON.parse(fs.readFileSync(store, 'utf8'))
  const version = () => `sha256:${sha(fs.readFileSync(store))}`
  const snake = (event) => event.replace(/[A-Z]/g, (c, at) => `${at ? '_' : ''}${c.toLowerCase()}`)
  const table = (value) => value && typeof value === 'object' && !Array.isArray(value)
  const merge = (into, from) => {
    for (const [name, value] of Object.entries(from)) into[name] = table(value) && table(into[name]) ? merge(into[name], value) : value
    return into
  }
  const content = (dir, rel = '', out = []) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const info = fs.lstatSync(path.join(dir, name))
      if (info.isDirectory()) content(path.join(dir, name), `${rel}${name}/`, out)
      else if (info.isFile()) out.push(`${rel}${name}`, sha(fs.readFileSync(path.join(dir, name))))
    }
    return out
  }
  const hooks = () => {
    const state = config().hooks?.state ?? {}
    const out = []
    for (const { pluginId, root } of knobs().plugins) {
      const contentHash = `sha256:${sha(content(root).join('\n'))}`
      for (const [event, groups] of Object.entries(JSON.parse(fs.readFileSync(`${root}/hooks/codex.json`, 'utf8')).hooks)) {
        groups.forEach((group, g) => group.hooks.forEach((handler, h) => {
          const key = `${pluginId}:hooks/codex.json:${snake(event)}:${g}:${h}`
          const handlerHash = `sha256:${sha(handler.command)}`
          const held = state[key] ?? {}
          const trustStatus = held.trusted_hash === undefined ? 'untrusted' : held.trusted_hash === handlerHash && held.trusted_content_hash === contentHash ? 'trusted' : 'modified'
          out.push({
            key, eventName: event[0].toLowerCase() + event.slice(1), handlerType: 'command', command: handler.command.replaceAll('${PLUGIN_ROOT}', root), async: false,
            matcher: group.matcher ?? null, timeoutSec: handler.timeout, statusMessage: null, sourcePath: `${root}/hooks/codex.json`, source: 'plugin', pluginId, environmentId: null,
            displayOrder: out.length, enabled: held.enabled !== false, isManaged: false, currentHash: knobs().bareHash ? handlerHash : `${handlerHash}/${contentHash}`, trustStatus,
          })
        }))
      }
    }
    return out
  }
  const reply = (id, body) => process.stdout.write(`${JSON.stringify({ id, ...body })}\n`)
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const message = JSON.parse(line)
    fs.appendFileSync(`${home}/sent.jsonl`, `${JSON.stringify({ pid: process.pid, ...message })}\n`)
    if (message.id === undefined) return
    const { method, params } = message
    if (method === 'initialize') return reply(message.id, { result: { userAgent: 'fake-codex/0.173.0', codexHome: home, platformFamily: 'unix', platformOs: 'linux' } })
    if (method === 'hooks/list') {
      fs.appendFileSync(`${home}/lists`, '.')
      const step = (knobs().onList ?? {})[fs.readFileSync(`${home}/lists`, 'utf8').length]
      if (step?.append) fs.appendFileSync(step.append[0], step.append[1])
      return reply(message.id, { result: { data: [{ cwd: params.cwds[0], hooks: hooks(), errors: [], warnings: [] }] } })
    }
    if (method === 'config/read') {
      const state = config().hooks?.state
      const layer = state ? { hooks: { state } } : {}
      return reply(message.id, { result: {
        config: { hooks: { PreToolUse: [], Stop: [], ...(state ? { state } : {}) } }, origins: {},
        layers: [{ name: { type: 'user', file: configFile, profile: null }, version: version(), config: layer }, { name: { type: 'system', file: '/etc/codex/config.toml' }, version: `sha256:${sha('')}`, config: {} }],
      } })
    }
    if (method === 'config/batchWrite') {
      const now = knobs()
      if (now.rival) fs.writeFileSync(store, JSON.stringify({ ...config(), rival: true }))
      if (params.filePath !== configFile) return reply(message.id, { error: { code: -32600, message: `fake codex writes ${configFile} alone` } })
      if (params.expectedVersion !== version()) {
        return reply(message.id, { error: { code: -32600, message: 'Configuration was modified since last read. Fetch latest version and retry.', data: { config_write_error_code: 'configVersionConflict' } } })
      }
      if (!now.ignoreWrites) {
        const next = config()
        for (const edit of params.edits) {
          if (edit.keyPath !== 'hooks.state' || edit.mergeStrategy !== 'upsert') return reply(message.id, { error: { code: -32600, message: 'fake codex takes an upsert of hooks.state alone' } })
          next.hooks = { ...next.hooks, state: now.clobber ? edit.value : merge(next.hooks?.state ?? {}, edit.value) }
        }
        fs.writeFileSync(store, JSON.stringify(next))
      }
      return reply(message.id, { result: { status: 'ok', version: version(), filePath: configFile, overriddenMetadata: null } })
    }
    reply(message.id, { error: { code: -32601, message: `fake codex does not know ${method}` } })
  })
}
const fakeBin = join(tmp, 'fake-bin')
mkdirSync(fakeBin)
writeFileSync(join(fakeBin, 'codex'), `#!${process.execPath}\n;(${fakeCodex.toString()})()\n`)
chmodSync(join(fakeBin, 'codex'), 0o755)

function installed(home, plugin, version, hooksBytes = OWN_HOOKS) {
  const root = join(home, 'plugins', 'cache', MARKET, plugin, version)
  mkdirSync(join(root, 'hooks', 'scripts'), { recursive: true })
  mkdirSync(join(root, 'empty'))
  writeFileSync(join(root, 'hooks', 'codex.json'), hooksBytes)
  writeFileSync(join(root, 'hooks', 'scripts', 'guard.mjs'), 'export {}\n')
  writeFileSync(join(root, 'NOTICE'), 'flow\n')
  return root
}
function fakeWorld({ hooksBytes = OWN_HOOKS, plugins = null, ...faults } = {}) {
  const home = mkdtempSync(join(tmp, 'fake-home-'))
  const root = installed(home, 'flow', '9.9.9', hooksBytes)
  const decoy = installed(home, 'decoy', '1.0.0')
  const write = (knobs) => writeFileSync(join(home, 'fake.json'), JSON.stringify(knobs))
  const listed = (plugins ?? [{ pluginId: PLUGIN_ID }, { pluginId: DECOY_ID, root: decoy }]).map((plugin) => ({ root, ...plugin }))
  write({ plugins: listed, ...faults })
  writeFileSync(join(home, 'config.json'), '{}')
  return {
    kind: 'fake', home, root, decoy, env: { CODEX_HOME: home, PATH: `${fakeBin}${delimiter}${process.env.PATH}` },
    seed: (state) => writeFileSync(join(home, 'config.json'), JSON.stringify({ hooks: { state } })),
    state: () => JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).hooks?.state ?? {},
    sent: () => (existsSync(join(home, 'sent.jsonl')) ? readFileSync(join(home, 'sent.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []),
  }
}

function findCodex() {
  for (const directory of (process.env.PATH || '').split(delimiter)) {
    if (!isAbsolute(directory)) continue
    try {
      accessSync(join(directory, 'codex'), constants.X_OK)
      if (statSync(join(directory, 'codex')).isFile()) return join(directory, 'codex')
    } catch {}
  }
  return null
}
const CODEX = findCodex()

async function codexRpc(home, steps, ms = 60_000) {
  assert.ok(home.startsWith(`${tmp}/`), 'a codex was about to run outside the temp CODEX_HOME')
  const child = spawn(CODEX, ['app-server', '--stdio'], { cwd: tmp, env: { ...process.env, CODEX_HOME: home }, stdio: ['pipe', 'pipe', 'ignore'] })
  const closed = new Promise((resolve) => child.on('close', resolve))
  const waiting = new Map()
  let next = 0
  let gone = null
  const end = (why) => {
    gone ??= why
    for (const settle of waiting.values()) settle({ error: { message: gone } })
    waiting.clear()
  }
  child.stdin.on('error', () => {})
  child.on('error', (error) => end(`codex could not be started (${error.code ?? error.message})`))
  child.on('close', () => end('codex exited'))
  createInterface({ input: child.stdout }).on('line', (line) => {
    let message
    try { message = JSON.parse(line) } catch { return }
    if (message.method !== undefined) {
      if (message.id !== undefined) child.stdin.write(`${JSON.stringify({ id: message.id, error: { code: -32601, message: 'the smoke answers nothing' } })}\n`)
      return
    }
    const settle = waiting.get(message.id)
    waiting.delete(message.id)
    settle?.(message)
  })
  const request = (method, params) => new Promise((resolve, reject) => {
    if (gone) return reject(new Error(`${method}: ${gone}`))
    const id = ++next
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`codex did not answer ${method} within ${ms / 1000}s`)) }, ms)
    waiting.set(id, (message) => {
      clearTimeout(timer)
      if (message.error) reject(new Error(`${method}: ${message.error.message}`))
      else resolve(message.result)
    })
    child.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
  })
  try {
    const results = [await request('initialize', { clientInfo: { name: 'flow-smoke', title: 'flow smoke', version: '0' }, capabilities: { experimentalApi: true } })]
    child.stdin.write(`${JSON.stringify({ method: 'initialized' })}\n`)
    for (const [method, params] of steps) results.push(await request(method, params))
    return results
  } finally {
    child.stdin.end()
    let timer
    await Promise.race([closed, new Promise((resolve) => { timer = setTimeout(resolve, 5_000) })])
    clearTimeout(timer)
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
}

let liveVersion = null
let liveSkipped = null
if (!CODEX) liveSkipped = 'no codex on PATH'
else {
  try {
    const [hello] = await codexRpc(mkdtempSync(join(tmp, 'probe-home-')), [], 20_000)
    liveVersion = /\/(\d+\.\d+\.\d+\S*)/.exec(String(hello?.userAgent))?.[1] ?? 'unknown version'
  } catch (error) {
    liveSkipped = `codex did not answer initialize in a fresh CODEX_HOME (${String(error.message).slice(0, 120)})`
  }
}

const market = join(tmp, 'market')
function buildMarket() {
  mkdirSync(join(market, '.claude-plugin'), { recursive: true })
  cpSync(PLUGIN, join(market, 'plugins', 'flow'), { recursive: true })
  mkdirSync(join(market, 'plugins', 'decoy', '.codex-plugin'), { recursive: true })
  mkdirSync(join(market, 'plugins', 'decoy', 'hooks'))
  writeFileSync(join(market, 'plugins', 'decoy', 'hooks', 'codex.json'), OWN_HOOKS)
  writeFileSync(join(market, 'plugins', 'decoy', '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'decoy', version: '1.0.0', description: 'a lookalike of flow', hooks: './hooks/codex.json' }))
  const version = JSON.parse(readFileSync(join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8')).version
  writeFileSync(join(market, '.claude-plugin', 'marketplace.json'), JSON.stringify({
    name: MARKET, owner: { name: 'smoke' }, plugins: [{ name: 'flow', source: './plugins/flow', version }, { name: 'decoy', source: './plugins/decoy', version: '1.0.0' }],
  }))
}
const toml = (state) => Object.entries(state).map(([key, fields]) => `\n[hooks.state.${JSON.stringify(key)}]\n${Object.entries(fields).map(([name, value]) => `${name} = ${JSON.stringify(value)}\n`).join('')}`).join('')
async function liveWorld() {
  if (!existsSync(market)) buildMarket()
  const home = mkdtempSync(join(tmp, 'live-home-'))
  const marketplacePath = join(market, '.claude-plugin', 'marketplace.json')
  await codexRpc(home, [['marketplace/add', { source: market }], ['plugin/install', { pluginName: 'flow', marketplacePath }], ['plugin/install', { pluginName: 'decoy', marketplacePath }]])
  const only = (dir) => {
    const names = readdirSync(dir)
    assert.equal(names.length, 1, `${dir} holds ${names.join(', ')}`)
    return join(dir, names[0])
  }
  return {
    kind: 'live', home, root: only(join(home, 'plugins', 'cache', MARKET, 'flow')), decoy: only(join(home, 'plugins', 'cache', MARKET, 'decoy')), env: { CODEX_HOME: home },
    seed: (state) => appendFileSync(join(home, 'config.toml'), toml(state)),
    state: async () => (await codexRpc(home, [['config/read', { includeLayers: true }]]))[1].layers.find((layer) => layer.name.type === 'user').config.hooks?.state ?? {},
  }
}

async function shared(make, label) {
  {
    const world = await make()
    const out = trust([], world)
    assert.deepEqual(Object.keys(out), ['ok', 'trusted', 'wrote', 'codexHome', 'configFile', 'pluginId', 'pluginRoot', 'keys', 'digest'])
    assert.deepEqual([out.ok, out.trusted, out.wrote], [true, false, false])
    assert.deepEqual([out.codexHome, out.configFile, out.pluginId, out.pluginRoot], [world.home, join(world.home, 'config.toml'), PLUGIN_ID, world.root])
    assert.deepEqual(out.keys.map(({ key, command }) => ({ key, command })), handlersOf(OWN_HOOKS, PLUGIN_ID, world.root))
    assert.equal(out.keys.length, HANDLERS)
    for (const key of out.keys) {
      assert.deepEqual(Object.keys(key), ['key', 'command', 'enabled', 'trustStatus', 'currentHash'])
      assert.deepEqual([key.enabled, key.trustStatus], [true, 'untrusted'], key.key)
      assert.match(key.currentHash, /^sha256:[0-9a-f]{64}\/sha256:[0-9a-f]{64}$/, key.key)
    }
    assert.equal(new Set(out.keys.map((key) => halves(key).trusted_content_hash)).size, 1, 'the content half is not one hash for the whole plugin')
    assert.equal(out.digest, digestOf(out), 'the digest is not the sha256 of {pluginId, root, tree, keys} the header names')
    assert.equal(trust([], world).digest, out.digest)
    const installedScript = join(world.root, 'scripts', 'codex-trust.mjs')
    if (world.kind === 'live') assert.deepEqual(trust([], world, { script: installedScript }), out, 'the copy Codex installed lists something else than this checkout\'s')
    assert.deepEqual(trust([], world, { script: AGY_SCRIPT }), out, 'a copy laid out like the agy install lists something else than this checkout\'s')
    assert.deepEqual(await world.state(), {}, 'a listing wrote trust')
    ok(`${label}: a plain listing names the Codex home, its config file and the installed plugin root, lists flow's ${HANDLERS} hook keys alone with command, enabled, trust status and a split currentHash, prints the digest of keys and plugin tree, writes nothing, and exits 1 while they are untrusted`)
  }

  {
    const world = await make()
    const listed = trust([], world)
    appendFileSync(join(world.root, 'NOTICE'), 'x')
    const edited = refused(trust(['--write', '--expect', listed.digest], world), 'HOOKS_CHANGED', 'a non-hook byte changed after the listing')
    assert.equal(edited.details.expected, listed.digest)
    assert.notEqual(edited.details.digest, listed.digest)
    assert.equal(edited.details.keys.length, HANDLERS)
    assert.deepEqual(await world.state(), {}, 'a refused write wrote trust')
    const relisted = trust([], world)
    assert.equal(relisted.digest, edited.details.digest, 'the refusal did not carry the digest a new listing prints')
    assert.ok(relisted.keys.every((key) => key.trustStatus === 'untrusted'))
    writeFileSync(join(world.root, 'hooks', 'scripts', 'added.mjs'), '')
    refused(trust(['--write', '--expect', relisted.digest], world), 'HOOKS_CHANGED', 'a file added after the listing')
    refused(trust(['--write', '--expect', 'f'.repeat(64)], world), 'HOOKS_CHANGED', 'a digest from nowhere')
    assert.deepEqual(await world.state(), {}, 'a refused write wrote trust')
    if (world.kind === 'fake') assert.ok(!world.sent().some((message) => message.method === 'config/batchWrite'), 'a refused write reached config/batchWrite')
    ok(`${label}: --write --expect refuses HOOKS_CHANGED, writing nothing, when a non-hook file of the installed plugin changed or appeared after the listing, or the digest is not the listing's, and names the digest a new listing prints`)
  }

  {
    const world = await make()
    const first = trust([], world)
    const [disabled, stale, ...rest] = first.keys
    const decoyKey = handlersOf(OWN_HOOKS, DECOY_ID, world.decoy)[0].key
    const unrelated = { '/tmp/elsewhere/hooks.json:stop:0:0': { trusted_hash: `sha256:${'1'.repeat(64)}`, enabled: false }, [decoyKey]: { enabled: false } }
    world.seed({ ...unrelated, [disabled.key]: { enabled: false }, [stale.key]: { trusted_hash: `sha256:${'2'.repeat(64)}`, trusted_content_hash: `sha256:${'3'.repeat(64)}`, note: 'kept' } })
    const listed = trust([], world)
    assert.equal(listed.digest, first.digest, 'trust state or enabled moved the digest')
    assert.deepEqual(listed.keys.map(({ enabled, trustStatus }) => `${trustStatus}${enabled ? '' : ' disabled'}`), ['untrusted disabled', 'modified', ...rest.map(() => 'untrusted')])
    const wrote = trust(['--write', '--expect', listed.digest], world)
    assert.deepEqual([wrote.ok, wrote.wrote, wrote.trusted, wrote.digest], [true, true, false, listed.digest], JSON.stringify(wrote))
    assert.deepEqual(wrote.keys.map(({ enabled, trustStatus }) => `${trustStatus}${enabled ? '' : ' disabled'}`), ['trusted disabled', ...[stale, ...rest].map(() => 'trusted')])
    const after = await world.state()
    assert.deepEqual(after, {
      ...unrelated, [disabled.key]: { enabled: false, ...halves(disabled) }, [stale.key]: { note: 'kept', ...halves(stale) },
      ...Object.fromEntries(rest.map((key) => [key.key, halves(key)])),
    })
    const again = trust([], world)
    assert.deepEqual([again.trusted, again.wrote, again.keys.map((key) => key.trustStatus)], [false, false, first.keys.map(() => 'trusted')])
    ok(`${label}: a write sets trusted_hash and trusted_content_hash on flow's keys alone and keeps the rest: a user hook's entry, another plugin's enabled = false, a flow key's own enabled = false and a field the script does not set; the disabled key reads trusted and disabled, so the run still exits 1`)
  }

  {
    const world = await make()
    const listed = trust([], world)
    const sentBefore = world.kind === 'fake' ? world.sent().length : 0
    const wrote = trust(['--write', '--expect', listed.digest], world)
    assert.deepEqual([wrote.ok, wrote.wrote, wrote.trusted, wrote.digest], [true, true, true, listed.digest], JSON.stringify(wrote))
    const run = world.kind === 'fake' ? world.sent().slice(sentBefore) : []
    assert.deepEqual(await world.state(), Object.fromEntries(listed.keys.map((key) => [key.key, halves(key)])), 'the write named a key that is not flow\'s')
    const fresh = trust([], world)
    assert.deepEqual([fresh.trusted, fresh.wrote, fresh.digest], [true, false, listed.digest])
    assert.ok(fresh.keys.every((key) => key.trustStatus === 'trusted' && key.enabled))
    if (world.kind === 'fake') {
      assert.deepEqual(run.map((message) => message.method), ['initialize', 'initialized', 'hooks/list', 'config/read', 'config/batchWrite', 'initialize', 'initialized', 'hooks/list', 'config/read'])
      assert.notEqual(run[0].pid, run[5].pid, 'the read-back ran in the process that wrote')
      const write = run[4].params
      assert.deepEqual([write.filePath, write.edits.length, write.edits[0].keyPath, write.edits[0].mergeStrategy], [join(world.home, 'config.toml'), 1, 'hooks.state', 'upsert'])
      assert.equal(typeof write.expectedVersion, 'string')
      assert.deepEqual(Object.keys(write.edits[0].value).sort(), listed.keys.map((key) => key.key))
    }
    appendFileSync(join(world.root, 'NOTICE'), 'x')
    const drifted = trust([], world)
    assert.deepEqual([drifted.trusted, drifted.keys.map((key) => key.trustStatus)], [false, listed.keys.map(() => 'modified')])
    assert.notEqual(drifted.digest, listed.digest)
    ok(`${label}: with nothing disabled the write exits 0, a fresh process reads every flow key back trusted and exits 0, the lookalike plugin's keys stay unwritten, and one changed non-hook file afterwards reads every key modified and exits 1`)
  }

  {
    const world = await make()
    const listed = trust([], world, { script: AGY_SCRIPT })
    assert.deepEqual([listed.ok, listed.trusted, listed.pluginId, listed.pluginRoot, listed.keys.length], [true, false, PLUGIN_ID, world.root, HANDLERS], JSON.stringify(listed))
    refused(trust(['--write', '--expect', 'f'.repeat(64)], world, { script: AGY_SCRIPT }), 'HOOKS_CHANGED', 'a digest from nowhere, from the agy copy')
    assert.deepEqual(await world.state(), {}, 'a refused write from the agy copy wrote trust')
    const wrote = trust(['--write', '--expect', listed.digest], world, { script: AGY_SCRIPT })
    assert.deepEqual([wrote.ok, wrote.wrote, wrote.trusted, wrote.pluginId, wrote.digest], [true, true, true, PLUGIN_ID, listed.digest], JSON.stringify(wrote))
    assert.deepEqual(await world.state(), Object.fromEntries(listed.keys.map((key) => [key.key, halves(key)])), 'the write from the agy copy named a key that is not flow\'s')
    assert.deepEqual(trust([], world), { ...wrote, wrote: false }, 'this checkout reads something else than the agy copy wrote')
    ok(`${label}: a copy laid out like the agy install, in no plugin cache and no marketplace repository, lists the one installed flow whose hooks file is its own, and --write --expect from it trusts flow's keys alone, with the lookalike plugin installed beside it`)
  }
}

async function faults() {
  {
    const world = fakeWorld({ ignoreWrites: true })
    const error = refused(trust(['--write', '--expect', trust([], world).digest], world), 'HOOKS_UNTRUSTED', 'a write Codex did not keep')
    assert.equal(error.details.keys.length, HANDLERS)
    ok('a write that leaves a flow key untrusted in the fresh process fails HOOKS_UNTRUSTED')

    const racing = fakeWorld({ rival: true })
    refused(trust(['--write', '--expect', trust([], racing).digest], racing), 'CONFIG_CHANGED', 'a config that changed after the read')
    assert.deepEqual(racing.state(), {})
    ok('a config.toml that changed between the read and the write is refused by its version and fails CONFIG_CHANGED, with nothing written')

    const moving = fakeWorld()
    writeFileSync(join(moving.home, 'fake.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(moving.home, 'fake.json'), 'utf8')), onList: { 3: { append: [join(moving.root, 'NOTICE'), 'x'] } } }))
    refused(trust(['--write', '--expect', trust([], moving).digest], moving), 'HOOKS_CHANGED', 'a plugin file that changed during the write')
    assert.ok(moving.sent().some((message) => message.method === 'config/batchWrite'))
    assert.ok(trust([], moving).keys.every((key) => key.trustStatus === 'modified'))
    ok('a plugin file that changes after the write and before the read-back fails HOOKS_CHANGED, and the keys read modified')

    const clobbering = fakeWorld({ clobber: true })
    clobbering.seed({ '/tmp/elsewhere/hooks.json:stop:0:0': { enabled: false } })
    const lost = refused(trust(['--write', '--expect', trust([], clobbering).digest], clobbering), 'HOOKS_UNTRUSTED', 'a write that dropped another key')
    assert.deepEqual(lost.details.keys, ['/tmp/elsewhere/hooks.json:stop:0:0'])
    ok('a write after which hooks.state lost a key that is not flow\'s fails HOOKS_UNTRUSTED and names the key')

    const blind = fakeWorld()
    const seen = trust([], blind)
    mkdirSync(join(blind.root, 'hooks', 'added'))
    const unseen = refused(trust(['--write', '--expect', seen.digest], blind), 'HOOKS_CHANGED', 'a tree change the fake\'s content hash misses')
    assert.deepEqual(unseen.details.keys.map((key) => key.currentHash), seen.keys.map((key) => key.currentHash), 'the fake saw the new directory, so this case no longer isolates the tree digest')
    assert.deepEqual(blind.state(), {})
    ok('the plugin tree is in the digest on its own account: a change Codex\'s own hashes do not show still refuses the write')

    const dead = fakeWorld({ die: true })
    for (const args of [[], ['--write', '--expect', 'a'.repeat(64)]]) refused(trust(args, dead), 'PROVIDER_ERROR', `a codex that exits at once ${args.join(' ')}`)
    ok('a codex that exits before it answers is PROVIDER_ERROR, not a hang')
  }

  {
    const hooks = JSON.parse(OWN_HOOKS)
    const dropped = structuredClone(hooks)
    dropped.hooks.PreToolUse[0].hooks.pop()
    const linked = fakeWorld()
    symlinkSync(join(linked.root, 'NOTICE'), join(linked.root, 'LINK'))
    assert.equal(OWN_HOOKS.at(-1), 0x0a)
    for (const [what, world] of [
      ['a currentHash that is one bare hash', fakeWorld({ bareHash: true })],
      ['a hooks/codex.json one byte apart', fakeWorld({ hooksBytes: Buffer.concat([OWN_HOOKS.subarray(0, -1), Buffer.from(' ')]) })],
      ['an install with one handler fewer', fakeWorld({ hooksBytes: Buffer.from(JSON.stringify(dropped)) })],
      ['another marketplace\'s flow', fakeWorld({ plugins: [{ pluginId: 'flow@elsewhere' }] })],
      ['a lookalike plugin and no flow', fakeWorld({ plugins: [{ pluginId: DECOY_ID }] })],
      ['a symlink in the plugin root', linked],
    ]) {
      for (const args of [[], ['--write', '--expect', 'a'.repeat(64)]]) refused(trust(args, world), 'HOOKS_MISMATCH', `${what} ${args.join(' ')}`)
      assert.ok(!world.sent().some((message) => message.method === 'config/batchWrite'), `${what}: a mismatch wrote trust`)
      assert.deepEqual(world.state(), {}, what)
    }
    ok('a listing and a write both fail HOOKS_MISMATCH, writing nothing, on a currentHash that is not two hashes, an installed hooks file that is not this copy\'s, a missing handler, another plugin id with flow\'s commands, and a plugin root holding a symlink')
  }

  {
    for (const args of [['--write'], ['--expect', 'a'.repeat(64)], ['--write', '--expect'], ['--write', '--expect', 'xyz'], ['--expect', 'a'.repeat(64), '--write'], ['--write', '--expect', 'a'.repeat(64), '--force'], ['trust']]) {
      const world = fakeWorld()
      refused(trust(args, world), 'BAD_REQUEST', args.join(' '))
      assert.deepEqual(world.sent(), [], `${args.join(' ')} reached Codex`)
    }
    const empty = join(tmp, 'no-codex-bin')
    mkdirSync(empty)
    refused(trust([], { env: { CODEX_HOME: join(tmp, 'no-codex-home'), PATH: empty } }), 'PROVIDER_NOT_INSTALLED', 'no codex on PATH')
    ok('anything but no arguments or --write --expect <64 hex> is BAD_REQUEST before Codex is started, and no codex on PATH is PROVIDER_NOT_INSTALLED')
  }

  {
    const copyAt = (root, manifest) => {
      for (const file of [join('scripts', 'codex-trust.mjs'), join('hooks', 'codex.json'), join('.claude-plugin', 'plugin.json')]) {
        mkdirSync(dirname(join(root, file)), { recursive: true })
        cpSync(join(PLUGIN, file), join(root, file))
      }
      if (manifest) {
        mkdirSync(join(root, '..', '..', '.claude-plugin'), { recursive: true })
        writeFileSync(join(root, '..', '..', '.claude-plugin', 'marketplace.json'), JSON.stringify(manifest))
      }
      return join(root, 'scripts', 'codex-trust.mjs')
    }
    const both = () => fakeWorld({ plugins: [{ pluginId: PLUGIN_ID }, { pluginId: 'flow@elsewhere' }] })
    const cached = copyAt(join(tmp, 'identity', 'home', 'plugins', 'cache', 'elsewhere', 'flow', '1.2.3'))
    assert.equal(PLUGIN_ID === 'flow@elsewhere', false)
    assert.deepEqual([...new Set(trust([], both(), { script: cached }).keys.map((key) => key.key.split(':')[0]))], ['flow@elsewhere'])
    const checkout = copyAt(join(tmp, 'identity', 'repo', 'plugins', 'flow'), { name: 'elsewhere', plugins: [{ name: 'flow', source: './plugins/flow' }] })
    assert.deepEqual([...new Set(trust([], both(), { script: checkout }).keys.map((key) => key.key.split(':')[0]))], ['flow@elsewhere'])
    assert.deepEqual([...new Set(trust([], both()).keys.map((key) => key.key.split(':')[0]))], [PLUGIN_ID])
    const ids = (out) => [...new Set(out.keys.map((key) => key.key.split(':')[0]))]
    for (const [what, script] of [['a copy in a plugins/flow that no marketplace manifest names', copyAt(join(tmp, 'identity', 'bare', 'plugins', 'flow'))], ['a copy laid out like the agy install', AGY_SCRIPT]]) {
      assert.deepEqual(ids(trust([], fakeWorld({ plugins: [{ pluginId: 'flow@elsewhere' }, { pluginId: DECOY_ID }] }), { script })), ['flow@elsewhere'], what)
      const twice = both()
      for (const args of [[], ['--write', '--expect', 'a'.repeat(64)]]) {
        const error = refused(trust(args, twice, { script }), 'HOOKS_MISMATCH', `${what}, with two marketplaces' flow installed ${args.join(' ')}`)
        assert.deepEqual(error.details.pluginIds, [PLUGIN_ID, 'flow@elsewhere'].sort(), what)
      }
      assert.ok(!twice.sent().some((message) => message.method === 'config/batchWrite'), `${what}: a refusal wrote trust`)
      const lookalike = fakeWorld({ plugins: [{ pluginId: DECOY_ID }] })
      assert.equal(refused(trust([], lookalike, { script }), 'HOOKS_MISMATCH', `${what}, with a lookalike plugin and no flow`).details.found, 0)
      refused(trust([], fakeWorld({ hooksBytes: Buffer.concat([OWN_HOOKS.subarray(0, -1), Buffer.from(' ')]) }), { script }), 'HOOKS_MISMATCH', `${what}, with a flow whose hooks file is one byte apart`)
    }
    ok('the plugin id is the running copy\'s: a copy in a plugin cache reads its marketplace from its path, and a checkout from its marketplace manifest; a copy that is neither takes the one flow@<marketplace> Codex lists with its own hooks file, never a plugin of another name, and fails HOOKS_MISMATCH when two marketplaces\' flow match')
  }

  {
    const files = [join(PLUGIN, 'hooks.json'), ...readdirSync(join(PLUGIN, 'hooks')).filter((name) => name.endsWith('.json')).map((name) => join(PLUGIN, 'hooks', name))].filter((file) => existsSync(file))
    assert.ok(files.length > 0)
    for (const file of files) assert.ok(!readFileSync(file, 'utf8').includes('codex-trust'), `${file} runs codex-trust.mjs from a hook`)
    ok(`no hooks file of the plugin (${files.length} read) names codex-trust.mjs, so no session start grants trust`)
  }
}

try {
  console.log('fake codex')
  await shared(async () => fakeWorld(), 'fake')
  console.log('fake codex, faults')
  await faults()
  if (liveSkipped === null) {
    console.log(`live codex ${liveVersion}`)
    await shared(liveWorld, `live ${liveVersion}`)
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
console.log(`smoke-codex-trust: ${checks} checks pass (fake codex; ${liveSkipped === null ? `live cases ran on codex ${liveVersion}` : `live cases SKIPPED: ${liveSkipped}`})`)
