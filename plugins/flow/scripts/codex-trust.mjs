#!/usr/bin/env node
// codex-trust.mjs [--write --expect <digest>]
//
// Reads Codex's trust in flow's own Codex hooks and, on the user's say-so, grants it. Codex skips
// a hook it does not trust without a word, and it untrusts every hook of a plugin when any file of
// the installed plugin changes, so after an install, a reinstall or a cache edit a Codex session
// runs with none of flow's guards until this has run. It is an operator command. Nothing at
// session start runs it, and no hooks file may name it: a hook that granted trust would approve
// whatever replaced the files the user looked at.
//
// stdout is one JSON line, and the exit status is 0 only when every flow hook reads trusted and
// enabled. A listing prints {ok: true, trusted, wrote, codexHome, configFile, pluginId,
// pluginRoot, keys: [{key, command, enabled, trustStatus, currentHash}], digest}, with trusted
// false and exit 1 while any key is untrusted, modified or disabled. A refusal prints {ok: false,
// error: {kind, message, details?}} and exits 1. The kinds are BAD_REQUEST, PROVIDER_NOT_INSTALLED,
// PROVIDER_ERROR, HOOKS_MISMATCH, HOOKS_CHANGED, CONFIG_CHANGED, HOOKS_UNTRUSTED and, for anything
// this script did not expect, INTERNAL.
//
// The profile. Every read is one `codex app-server --stdio` process (the codex on PATH, absolute
// entries only) in the caller's environment, so CODEX_HOME picks the Codex this is about. The
// answer names it: codexHome is what initialize reports, and configFile is the base user layer of
// config/read, the config.toml a write edits.
//
// Flow's keys. Codex keys a hook's trust by position, <pluginId>:hooks/codex.json:<event>:<group>:
// <handler>. Flow's are the plugin-source entries of hooks/list for which all of these hold:
//   - the pluginId is flow@<marketplace>, the marketplace this copy of flow came from. A plugin
//     manager installs flow at <home>/plugins/cache/<marketplace>/flow/<version>, so a copy there
//     reads the marketplace from its own path, and a source checkout reads the name from the
//     manifest of the marketplace repository whose plugins/flow it is. A copy that is neither
//     names no marketplace: the one install-agy.mjs writes under ~/.local/share/flow/agy, which
//     an Antigravity session runs this from. Its id is the one flow@<marketplace> that the next
//     rule finds, and two of them fail HOOKS_MISMATCH rather than guess one.
//   - the command is a handler command of this copy's hooks/codex.json with ${PLUGIN_ROOT} standing
//     for one plugin root, the sourcePath is that root's hooks/codex.json, and that file's bytes are
//     this copy's hooks/codex.json's bytes.
// The root is the copy Codex installed, which need not be the copy this runs from. There must be
// exactly one key per handler, all from one root, each starting <pluginId>:hooks/codex.json: and
// each with a currentHash of the shape below, or the run fails HOOKS_MISMATCH: the flow Codex
// installed is another version than this one, or Codex changed what it reports. Another plugin's,
// a project's or the user's own hook is never listed and never written.
//
// The digest is what the user approves. It is the sha256 of the JSON of {pluginId, root, tree,
// keys}: keys is every [key, command, currentHash] sorted by key, and tree is a digest of the
// whole installed plugin root, the sha256 of the JSON of one entry per directory and file under
// it, the root included as '': [<relative path>, 'dir', null] or [<relative path>, 'file', <sha256
// of its bytes>], with / between segments, sorted by code unit. Every entry is read through
// lstat, and a file through an O_NOFOLLOW and O_NONBLOCK open and fstat, so no link is followed and
// no FIFO blocks the walk. A symlink, any other entry type or an entry that cannot be read fails
// HOOKS_MISMATCH. Trust status and enabled are not in the digest, so a write does not change it.
//
// --write --expect <digest> takes the digest of the listing the user was shown. In one process it
// reads the keys, the tree and the config again and fails HOOKS_CHANGED, writing nothing, unless
// the digest is the expected one, so a changed command, key or plugin file, hook or not, is never
// trusted on an old approval. It then sends one config/batchWrite: an upsert of hooks.state
// holding flow's keys and no other, each as the table config/read showed for that key with
// trusted_hash and trusted_content_hash set, to the configFile it read and with that read's
// version as expectedVersion. A config that changed since the read is refused by Codex and fails
// CONFIG_CHANGED. Then a second, fresh process reads everything again, and the run fails
// HOOKS_CHANGED when the digest moved during the write, and HOOKS_UNTRUSTED when a flow key does
// not read trusted or hooks.state is not exactly what it was before with flow's keys merged in.
// An enabled = false is kept like any other field, so a key the user disabled reads trusted and
// disabled afterwards, and the run prints trusted false and exits 1.
//
// Read from codex-cli 0.173.0 on 2026-12-02, in a disposable CODEX_HOME:
//   - hooks/list reports a plugin hook's currentHash as sha256:<handler>/sha256:<content>, where
//     the content half is one hash for the whole plugin root. config.toml holds the halves as
//     trusted_hash and trusted_content_hash, and a key reads trusted when both match.
//   - a key with a trusted_hash and no trusted_content_hash reads trusted at once: Codex records
//     the content hash it finds at that moment under <CODEX_HOME>/.hook-trust/ and holds the key
//     to it from then on. That is trust in whatever is installed when Codex next looks, so the
//     write always sets both fields.
//   - an upsert of hooks.state merges table by table: keys the edit does not name and fields it
//     does not set stay, enabled = false and fields Codex does not know included.
//   - a wrong expectedVersion is refused with data.config_write_error_code configVersionConflict.

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = realpathSync(join(HERE, '..'))
const CODEX_HOOKS = join(PLUGIN_ROOT, 'hooks', 'codex.json')
const VERSION = JSON.parse(readFileSync(join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version
const STEP_MS = 30_000
const CLOSE_MS = 5_000
const DIGEST = /^[0-9a-f]{64}$/
const CURRENT_HASH = /^(sha256:[0-9a-f]{64})\/(sha256:[0-9a-f]{64})$/
const USAGE = 'usage: codex-trust.mjs [--write --expect <digest>]'

class TrustError extends Error {
  constructor(kind, message, details) { super(message); this.kind = kind; this.details = details }
}
const fail = (kind, message, details) => { throw new TrustError(kind, message, details) }
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const clip = (text) => String(text ?? '').replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, 500)
const table = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : null)

function findCodex() {
  for (const directory of (process.env.PATH || '').split(delimiter)) {
    if (!isAbsolute(directory)) continue
    const path = join(directory, 'codex')
    try {
      accessSync(path, constants.X_OK)
      if (statSync(path).isFile()) return path
    } catch {}
  }
  return null
}

function connect(child) {
  const pending = new Map()
  let next = 0
  let gone = null
  const lost = (method) => new TrustError('PROVIDER_ERROR', `The Codex App Server ${gone} before it answered ${method}; run codex app-server yourself to see its stderr.`)
  const write = (message) => { if (!gone) child.stdin.write(`${JSON.stringify(message)}\n`) }
  const end = (why) => {
    gone ??= why
    for (const [id, entry] of pending) {
      pending.delete(id)
      entry.lose()
    }
  }
  child.stdin.on('error', () => {})
  child.stderr.on('data', () => {})
  child.on('error', () => end('could not be started'))
  child.on('close', () => end('exited'))
  createInterface({ input: child.stdout }).on('line', (line) => {
    let message
    try { message = JSON.parse(line) } catch {}
    if (!table(message)) return
    if (typeof message.method === 'string') {
      if (Object.hasOwn(message, 'id')) write({ id: message.id, error: { code: -32601, message: `codex-trust.mjs does not answer ${clip(message.method)}.` } })
      return
    }
    const entry = pending.get(message.id)
    if (!entry) return
    pending.delete(message.id)
    if (message.error) entry.refuse(message.error)
    else entry.resolve(message.result ?? {})
  })
  return {
    request(method, params) {
      return new Promise((resolve, reject) => {
        if (gone) {
          reject(lost(method))
          return
        }
        const id = ++next
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new TrustError('PROVIDER_ERROR', `The Codex App Server did not answer ${method} within ${STEP_MS / 1000}s.`))
        }, STEP_MS)
        pending.set(id, {
          resolve: (result) => { clearTimeout(timer); resolve(result) },
          refuse: (error) => {
            clearTimeout(timer)
            const refusal = new TrustError('PROVIDER_ERROR', `Codex refused ${method}: ${clip(error?.message)}`)
            refusal.writeCode = error?.data?.config_write_error_code
            reject(refusal)
          },
          lose: () => { clearTimeout(timer); reject(lost(method)) },
        })
        write({ id, method, params })
      })
    },
    notify(method) { write({ method }) },
    close() { child.stdin.end() },
  }
}

async function withCodex(cwd, steps) {
  const bin = findCodex()
  if (!bin) fail('PROVIDER_NOT_INSTALLED', 'No codex executable is on PATH, so Codex\'s hook trust cannot be read.')
  const child = spawn(bin, ['app-server', '--stdio'], { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
  const closed = new Promise((resolve) => child.on('close', resolve))
  const rpc = connect(child)
  try {
    const hello = await rpc.request('initialize', { clientInfo: { name: 'flow-codex-trust', title: 'Flow Codex hook trust', version: VERSION }, capabilities: { experimentalApi: true } })
    rpc.notify('initialized')
    return await steps(rpc, hello)
  } finally {
    rpc.close()
    let timer
    await Promise.race([closed, new Promise((resolve) => { timer = setTimeout(resolve, CLOSE_MS) })])
    clearTimeout(timer)
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
}

function flowHandlers() {
  const handlers = []
  for (const groups of Object.values(JSON.parse(readFileSync(CODEX_HOOKS, 'utf8')).hooks)) {
    for (const group of groups) {
      for (const handler of group.hooks) {
        if (handler.type !== 'command') continue
        const parts = handler.command.split('${PLUGIN_ROOT}').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        handlers.push({ command: handler.command, pattern: new RegExp(`^${parts.join('(.+)')}$`) })
      }
    }
  }
  return handlers
}

function ownPluginId() {
  const parts = PLUGIN_ROOT.split(sep)
  const at = parts.length - 5
  if (at >= 0 && parts[at] === 'plugins' && parts[at + 1] === 'cache' && parts[at + 2] !== '' && parts[at + 3] === 'flow') return `flow@${parts[at + 2]}`
  const repo = dirname(dirname(PLUGIN_ROOT))
  let manifest = null
  try { manifest = JSON.parse(readFileSync(join(repo, '.claude-plugin', 'marketplace.json'), 'utf8')) } catch {}
  const entry = Array.isArray(manifest?.plugins) ? manifest.plugins.find((plugin) => plugin?.name === 'flow') : undefined
  let source = null
  try { source = realpathSync(join(repo, entry.source)) } catch {}
  return typeof manifest?.name === 'string' && manifest.name !== '' && source === PLUGIN_ROOT ? `flow@${manifest.name}` : null
}

function flowKeys(listed, handlers) {
  if (!Array.isArray(listed?.data)) fail('PROVIDER_ERROR', 'Codex answered hooks/list without a list.')
  const named = ownPluginId()
  const own = readFileSync(CODEX_HOOKS)
  const same = new Map()
  const sameBytes = (path) => {
    if (!same.has(path)) {
      let equal = false
      try { equal = statSync(path).isFile() && readFileSync(path).equals(own) } catch {}
      same.set(path, equal)
    }
    return same.get(path)
  }
  const byKey = new Map()
  for (const scope of listed.data) {
    for (const hook of Array.isArray(scope?.hooks) ? scope.hooks : []) {
      if (hook?.source !== 'plugin' || hook.handlerType !== 'command' || typeof hook.key !== 'string' || typeof hook.command !== 'string') continue
      if (named === null ? typeof hook.pluginId !== 'string' || !hook.pluginId.startsWith('flow@') : hook.pluginId !== named) continue
      for (const handler of handlers) {
        const match = handler.pattern.exec(hook.command)
        const roots = new Set(match ? match.slice(1) : [])
        if (roots.size !== 1) continue
        const [root] = roots
        if (hook.sourcePath !== `${root}/hooks/codex.json` || !sameBytes(hook.sourcePath)) continue
        byKey.set(hook.key, { hook, handler, root })
      }
    }
  }
  const found = [...byKey.values()]
  const ids = [...new Set(found.map(({ hook }) => hook.pluginId))].sort()
  if (ids.length > 1) {
    fail('HOOKS_MISMATCH', `This copy of flow is in no plugin cache and no marketplace repository, so it names no marketplace, and Codex lists ${ids.length} plugins (${ids.join(', ')}) whose hooks/codex.json is this copy's. Run the copy Codex installed instead: <its plugin root>/scripts/codex-trust.mjs.`, { pluginIds: ids })
  }
  const pluginId = named ?? ids[0] ?? null
  const roots = new Set(found.map(({ root }) => root))
  const unmatched = handlers.filter((handler) => found.filter((entry) => entry.handler === handler).length !== 1)
  const keyed = found.every(({ hook }) => hook.key.startsWith(`${pluginId}:hooks/codex.json:`))
  if (unmatched.length > 0 || found.length !== handlers.length || roots.size !== 1 || !keyed) {
    fail('HOOKS_MISMATCH', `Codex lists ${found.length} hook(s) of ${pluginId ?? 'any flow@<marketplace>'} that run flow's Codex handlers from a hooks/codex.json identical to this copy's, and this copy of flow registers ${handlers.length}, one each, from one root. The flow Codex installed is another version than this one, or is not installed or enabled, so its trust cannot be read against this copy.`,
      { pluginId, expected: handlers.length, found: found.length, unmatched: unmatched.map((handler) => handler.command) })
  }
  const odd = found.filter(({ hook }) => typeof hook.currentHash !== 'string' || !CURRENT_HASH.test(hook.currentHash)).map(({ hook }) => hook.key)
  if (odd.length > 0) {
    fail('HOOKS_MISMATCH', `Codex reports ${odd.length} of flow's hooks with a currentHash that is not sha256:<handler>/sha256:<content>, the shape this flow knows how to trust, so nothing is read or written against it.`, { pluginId, keys: odd })
  }
  const keys = found.map(({ hook }) => ({ key: hook.key, command: hook.command, enabled: hook.enabled !== false, trustStatus: hook.trustStatus, currentHash: hook.currentHash }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  return { pluginId, root: [...roots][0], keys }
}

function pluginTree(root) {
  const refuse = (rel, what) => fail('HOOKS_MISMATCH', `The flow plugin Codex installed holds what flow cannot digest (${rel === '' ? 'the plugin root' : rel} ${what}), so a change to it could go unseen. Reinstall flow on Codex.`, { pluginRoot: root })
  if (!isAbsolute(root)) refuse('', 'is not an absolute path')
  const entries = []
  const pending = [['', root]]
  while (pending.length > 0) {
    const [rel, path] = pending.pop()
    let info
    try { info = lstatSync(path) } catch (error) { refuse(rel, `cannot be read (${error.code ?? 'error'})`) }
    if (info.isDirectory()) {
      entries.push([rel, 'dir', null])
      let names
      try { names = readdirSync(path) } catch (error) { refuse(rel, `cannot be listed (${error.code ?? 'error'})`) }
      for (const name of names) pending.push([rel === '' ? name : `${rel}/${name}`, join(path, name)])
    } else if (info.isFile()) {
      let fd = null
      let bytes = null
      try {
        fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        if (fstatSync(fd).isFile()) bytes = readFileSync(fd)
      } catch (error) {
        refuse(rel, `cannot be read (${error.code ?? 'error'})`)
      } finally {
        if (fd !== null) closeSync(fd)
      }
      if (bytes === null) refuse(rel, 'stopped being a regular file while it was read')
      entries.push([rel, 'file', sha256(bytes)])
    } else refuse(rel, info.isSymbolicLink() ? 'is a symlink' : 'is neither a regular file nor a directory')
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return sha256(JSON.stringify(entries))
}

function userLayer(read) {
  const layer = (Array.isArray(read?.layers) ? read.layers : []).find((entry) => entry?.name?.type === 'user' && entry.name.profile == null)
  if (typeof layer?.name?.file !== 'string' || typeof layer.version !== 'string') fail('PROVIDER_ERROR', 'Codex answered config/read without a base user layer that names its file and version.')
  const state = layer.config?.hooks?.state
  if (state !== undefined && !table(state)) fail('PROVIDER_ERROR', 'Codex answered config/read with a hooks.state that is not a table.')
  return { configFile: layer.name.file, version: layer.version, state: state ?? {} }
}

async function read(rpc, hello, cwd, handlers) {
  const { pluginId, root, keys } = flowKeys(await rpc.request('hooks/list', { cwds: [cwd] }), handlers)
  const tree = pluginTree(root)
  const { configFile, version, state } = userLayer(await rpc.request('config/read', { includeLayers: true }))
  const digest = sha256(JSON.stringify({ pluginId, root, tree, keys: keys.map(({ key, command, currentHash }) => [key, command, currentHash]) }))
  return { codexHome: typeof hello?.codexHome === 'string' ? hello.codexHome : null, configFile, version, state, pluginId, root, keys, digest }
}

const untrusted = (keys) => keys.filter((key) => key.trustStatus !== 'trusted')
const answer = (seen, wrote) => ({
  ok: true, trusted: seen.keys.every((key) => key.trustStatus === 'trusted' && key.enabled), wrote,
  codexHome: seen.codexHome, configFile: seen.configFile, pluginId: seen.pluginId, pluginRoot: seen.root, keys: seen.keys, digest: seen.digest,
})

function expectedDigest(argv) {
  if (argv.length === 0) return null
  if (argv.length !== 3 || argv[0] !== '--write' || argv[1] !== '--expect') fail('BAD_REQUEST', USAGE)
  if (!DIGEST.test(argv[2])) fail('BAD_REQUEST', `--expect takes the 64 hex digest a plain listing printed. ${USAGE}`)
  return argv[2]
}

async function trust(argv) {
  const expected = expectedDigest(argv)
  const cwd = realpathSync(process.cwd())
  const handlers = flowHandlers()
  if (expected === null) return answer(await withCodex(cwd, (rpc, hello) => read(rpc, hello, cwd, handlers)), false)
  const wanted = await withCodex(cwd, async (rpc, hello) => {
    const seen = await read(rpc, hello, cwd, handlers)
    if (seen.digest !== expected) {
      fail('HOOKS_CHANGED', 'Flow\'s Codex hooks or the installed plugin\'s files are not what was listed under the expected digest, so nothing was written. List again and show the user the new list.',
        { expected, digest: seen.digest, pluginRoot: seen.root, keys: seen.keys })
    }
    const value = Object.fromEntries(seen.keys.map(({ key, currentHash }) => {
      const [, handler, content] = CURRENT_HASH.exec(currentHash)
      return [key, { ...table(seen.state[key]), trusted_hash: handler, trusted_content_hash: content }]
    }))
    try {
      await rpc.request('config/batchWrite', { edits: [{ keyPath: 'hooks.state', value, mergeStrategy: 'upsert' }], filePath: seen.configFile, expectedVersion: seen.version, reloadUserConfig: true })
    } catch (error) {
      if (error?.writeCode !== 'configVersionConflict') throw error
      fail('CONFIG_CHANGED', `${seen.configFile} changed between this run's read and its write, so Codex wrote nothing. Run it again.`, { configFile: seen.configFile })
    }
    return { ...seen.state, ...value }
  })
  const after = await withCodex(cwd, (rpc, hello) => read(rpc, hello, cwd, handlers))
  if (after.digest !== expected) {
    fail('HOOKS_CHANGED', 'Flow\'s Codex hooks or the installed plugin\'s files changed while the trust was written, so what Codex holds is trust in the list that was approved and not in what is installed now. List again and show the user the new list.',
      { expected, digest: after.digest, pluginRoot: after.root, keys: after.keys })
  }
  const still = untrusted(after.keys)
  if (still.length > 0) fail('HOOKS_UNTRUSTED', `A fresh Codex process still reads ${still.length} of flow's hooks as not trusted after the write.`, { configFile: after.configFile, keys: still })
  if (!isDeepStrictEqual(after.state, wanted)) {
    const moved = [...new Set([...Object.keys(wanted), ...Object.keys(after.state)])].filter((key) => !isDeepStrictEqual(after.state[key], wanted[key])).sort()
    fail('HOOKS_UNTRUSTED', `Flow's hooks read trusted, but hooks.state in ${after.configFile} is not what it held before the write with flow's keys merged in. Check these keys by hand.`, { configFile: after.configFile, keys: moved })
  }
  return answer(after, true)
}

let out
try {
  out = await trust(process.argv.slice(2))
} catch (error) {
  out = error instanceof TrustError
    ? { ok: false, error: { kind: error.kind, message: error.message, ...(error.details ? { details: error.details } : {}) } }
    : { ok: false, error: { kind: 'INTERNAL', message: `codex-trust.mjs failed unexpectedly: ${String(error?.message ?? error).split('\n')[0].slice(0, 200)}` } }
}
process.stdout.write(`${JSON.stringify(out)}\n`)
process.exitCode = out.ok && out.trusted ? 0 : 1
