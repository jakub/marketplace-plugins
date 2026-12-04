#!/usr/bin/env node
// Install flow for Antigravity (agy) from a committed ref of this checkout.
//
//   install-agy.mjs [--ref <rev>] [--dest <dir>] [--plugins-json <file>] [--dry-run]
//
// agy loads native plugins from the paths `plugins.json` names, and nothing pins them to a commit,
// so pointing it at a working tree runs whatever is on disk mid-edit. This writes
// `git archive <sha> plugins/flow` into `<dest>/<version>-<sha12>/flow/`, outside any working tree,
// and registers `{ "path": "<dest>/<version>-<sha12>", "include_only": ["flow"] }` in plugins.json.
// agy scans each entry's path one level deep, so the version directory holds flow and nothing else.
// The rule is the other hosts' rule: commit, push, reinstall. Nothing runs this automatically.
//
//   --ref           the commit to install, default HEAD. Only HEAD refuses a dirty tree, because
//                   only HEAD can be mistaken for the files on disk; a dirty plugins/flow, untracked
//                   files included, would not be what gets installed.
//   --dest          default ~/.local/share/flow/agy; a leading ~ is the home directory
//   --plugins-json  default ~/.gemini/config/plugins.json; a leading ~ is the home directory
//   --dry-run       resolve and report, write nothing
//
// The version is the one in plugins/flow/.antigravity-plugin/plugin.json at that commit, and a
// commit without that manifest is refused. So is one whose plugins/flow holds a symlink: flow ships
// none, and a link would point the installed copy back outside it.
//
// A `<version>-<sha12>` directory that already exists is reused as it stands and reported as
// `reused`. It is never deleted or rewritten, because an agy session may be running its hooks from
// it, and agy blocks every tool call whose hook is missing.
//
// plugins.json keeps every key and entry it held, except an earlier entry this installer wrote: one
// whose path is a `<version>-<sha12>` directory directly under --dest and whose include_only is
// exactly ["flow"]. That entry is replaced; its directory stays on disk. An unreadable plugins.json
// is refused, never overwritten. One that is a symlink is written through to the file it names,
// and that file and its directory are created when the link dangles: T3's private agy home holds
// such a link to ~/.gemini/config/plugins.json, which may not exist yet. A link loop is refused.
// Any other entry that can load flow is reported under `alsoLoadsFlow`, because agy would then load
// two copies; an entry whose `exclude` names flow cannot.
//
// Prints one JSON line on stdout: {"ok":true,...} with exit 0, or {"ok":false,"error":...} with
// exit 1. A usage error exits 2 and writes nothing: an unknown flag, or --ref, --dest or
// --plugins-json with no value or with a value that starts with `--`. So `--dest --dry-run` is
// refused, never an install into a directory named --dry-run.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const USAGE = 'usage: install-agy.mjs [--ref <rev>] [--dest <dir>] [--plugins-json <file>] [--dry-run]'
const PLUGIN = 'plugins/flow'
const MANIFEST = `${PLUGIN}/.antigravity-plugin/plugin.json`
const INSTALLED = /^[0-9A-Za-z][0-9A-Za-z.+-]*-[0-9a-f]{12}$/
const LINK_HOPS = 40

function parse(argv) {
  const options = { ref: 'HEAD', dest: join(homedir(), '.local', 'share', 'flow', 'agy'), pluginsJson: join(homedir(), '.gemini', 'config', 'plugins.json'), dryRun: false }
  const valued = { '--ref': 'ref', '--dest': 'dest', '--plugins-json': 'pluginsJson' }
  for (let at = 0; at < argv.length; at++) {
    const flag = argv[at]
    if (flag === '--dry-run') options.dryRun = true
    else if (valued[flag] && typeof argv[at + 1] === 'string' && argv[at + 1] !== '' && !argv[at + 1].startsWith('--')) options[valued[flag]] = argv[++at]
    else return null
  }
  return options
}

const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const expandHome = (path) => (path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path)

// The file a plugins.json path writes to: the path itself, or the end of the links it names. Each
// link is read by hand, because realpathSync refuses one whose target does not exist yet, and a
// rename onto the path would replace the link with a file. A link is relative to the directory
// that really holds it.
function writeTarget(file) {
  let target = file
  for (let hops = 0; hops < LINK_HOPS; hops++) {
    let link
    try {
      link = readlinkSync(target)
    } catch (error) {
      if (error.code === 'EINVAL' || error.code === 'ENOENT') return target
      throw error
    }
    target = resolve(realpathSync(dirname(target)), link)
  }
  throw new Error(`${file} is a symlink loop; fix it by hand, nothing was written`)
}

function install({ ref, dest, pluginsJson, dryRun }) {
  const here = dirname(fileURLToPath(import.meta.url))
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 })
  const repo = git('-C', here, 'rev-parse', '--show-toplevel').trim()
  const sha = git('-C', repo, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim()
  if (ref === 'HEAD') {
    const dirty = git('-C', repo, 'status', '--porcelain', '--untracked-files=all', '--', PLUGIN)
    if (dirty !== '') throw new Error(`${PLUGIN} has uncommitted changes, and HEAD would install without them. Commit them, or pass --ref <rev> to install a commit as it is`)
  }
  let manifest
  try {
    manifest = JSON.parse(git('-C', repo, 'show', `${sha}:${MANIFEST}`))
  } catch {
    throw new Error(`${sha.slice(0, 12)} has no readable ${MANIFEST}, so it has no agy plugin to install`)
  }
  const version = manifest?.version
  if (typeof version !== 'string' || !INSTALLED.test(`${version}-${sha.slice(0, 12)}`)) throw new Error(`${MANIFEST} at ${sha.slice(0, 12)} has no usable version`)

  const root = resolve(expandHome(dest))
  const path = join(root, `${version}-${sha.slice(0, 12)}`)
  const configFile = resolve(expandHome(pluginsJson))
  let config = { entries: [] }
  if (existsSync(configFile)) {
    try { config = JSON.parse(readFileSync(configFile, 'utf8')) } catch (error) { throw new Error(`${configFile} cannot be read as JSON (${error.message}); fix it by hand, nothing was written`) }
    if (!plainObject(config) || (config.entries !== undefined && !Array.isArray(config.entries))) throw new Error(`${configFile} is not a plugins.json with an entries array; nothing was written`)
  }
  const entries = config.entries ?? []
  const ours = (entry) => plainObject(entry) && typeof entry.path === 'string' &&
    dirname(resolve(expandHome(entry.path))) === root && INSTALLED.test(basename(entry.path)) &&
    Array.isArray(entry.include_only) && entry.include_only.length === 1 && entry.include_only[0] === 'flow'
  const replaced = entries.filter(ours).map((entry) => entry.path)
  const excludesFlow = (entry) => Array.isArray(entry.exclude) && entry.exclude.includes('flow')
  const alsoLoadsFlow = entries.filter((entry) => !ours(entry) && plainObject(entry) && typeof entry.path === 'string' && !excludesFlow(entry) &&
    (Array.isArray(entry.include_only) ? entry.include_only.includes('flow') : existsSync(join(resolve(expandHome(entry.path)), 'flow'))))
    .map((entry) => entry.path)
  const next = { ...config, entries: [...entries.filter((entry) => !ours(entry)), { path, include_only: ['flow'] }] }
  const reused = existsSync(path)
  const target = writeTarget(configFile)

  if (!dryRun) {
    if (!reused) extract({ repo, sha, root, path })
    mkdirSync(dirname(target), { recursive: true })
    const temp = `${target}.${process.pid}.tmp`
    writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`)
    renameSync(temp, target)
  }
  return { ok: true, ref, sha, version, path, pluginsJson: configFile, replaced, alsoLoadsFlow, reused, dryRun }
}

function extract({ repo, sha, root, path }) {
  mkdirSync(root, { recursive: true })
  const staging = mkdtempSync(join(root, '.staging-'))
  try {
    const archive = execFileSync('git', ['-C', repo, 'archive', '--format=tar', sha, PLUGIN], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 })
    execFileSync('tar', ['-x', '-C', staging], { input: archive, stdio: ['pipe', 'ignore', 'pipe'] })
    if (!existsSync(join(staging, MANIFEST))) throw new Error(`the archive of ${sha.slice(0, 12)} holds no ${MANIFEST}`)
    const link = readdirSync(staging, { recursive: true, withFileTypes: true }).find((entry) => entry.isSymbolicLink())
    if (link) throw new Error(`${sha.slice(0, 12)} holds a symlink (${relative(staging, join(link.parentPath, link.name))}), and flow ships none, so nothing was installed`)
    renameSync(join(staging, 'plugins'), path)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

const options = parse(process.argv.slice(2))
if (options === null) {
  process.stderr.write(`${USAGE}\n`)
  process.exit(2)
}
try {
  process.stdout.write(`${JSON.stringify(install(options))}\n`)
} catch (error) {
  const detail = String(error?.stderr ?? '').trim()
  process.stdout.write(`${JSON.stringify({ ok: false, error: detail ? `${error.message.split('\n')[0]}: ${detail}` : error.message })}\n`)
  process.exitCode = 1
}
