#!/usr/bin/env node
// Smoke for the delegate server: the real server and runner over stdio, real Git repositories in a
// temp directory, and two fake provider executables first on a temp PATH. Each fake records its
// argv, cwd and environment under the job's id in a calls directory, where the job's end cannot
// remove it, and answers in the mode a FLOW_FAKE_MODE=<mode> token in the prompt names. The fake
// Codex is an App Server peer that also records every request and response; the fake Claude is a
// stream-json control-channel peer that records every frame it is written. In the steer modes each
// takes a steer during its turn: the fake Codex through turn/steer, the fake Claude as a second
// user message that it folds in or runs as the next turn. The fakes speak the protocol subset the
// transports use, in the shapes Codex CLI 0.159.0 and Claude Code 2.1.284 answer with, and in drift
// mode each answers the way a CLI that changed its protocol would, for the doctor to catch. Every
// init frame the fake Claude opens lists the two plugins Claude Code 2.1.285 compiles in, as a live
// turn listed them. No network, no model.
// Run: node test/flow/smoke-delegate.mjs

import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs, { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { seatPayload } from '../../plugins/flow/lib/charter-payload.mjs'
import { transport as claudeTransport } from '../../plugins/flow/delegate/claude-control.mjs'
import { transport as codexTransport } from '../../plugins/flow/delegate/codex-app-server.mjs'
import * as jobs from '../../plugins/flow/delegate/jobs.mjs'
import { checkAnswer, FINDINGS_SCHEMA, REVIEW_INSTRUCTION, reviewPrompt, schemaProblem, validate } from '../../plugins/flow/delegate/schema.mjs'
import * as seatStore from '../../plugins/flow/lib/seat-store.mjs'
import { RETENTION_MS } from '../../plugins/flow/lib/state-dir.mjs'

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugins', 'flow')
const MAIN = join(PLUGIN, 'delegate', 'main.mjs')
const SEAT = seatPayload(readFileSync(join(PLUGIN, 'charter', 'charter.md'), 'utf8'))
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'flow-smoke-delegate-')))
const [home, fakeBin, state, repo, other, calls] = ['home', 'bin', 'state', 'repo', 'other', 'calls'].map((name) => join(tmp, name))
// Where every job's private TMPDIR lives, whatever HOME or the state directory is.
const TMP_ROOT = realpathSync('/tmp')
// What a case puts in /tmp itself, outside the smoke's own directory, removed at the end.
const strays = []
const pathWith = (...dirs) => [...dirs, dirname(process.execPath), '/usr/bin', '/bin'].join(':')
const ENV = { PATH: pathWith(fakeBin), HOME: home, LANG: 'C.UTF-8', FLOW_DELEGATION_STATE_DIR: state, SMOKE_LEAK: 'host-only' }
// The cases that drive jobs.mjs in this process use the same state directory as the server.
process.env.FLOW_DELEGATION_STATE_DIR = state
const gitEnv = { ...ENV, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'smoke',
  GIT_AUTHOR_EMAIL: 'smoke@example.invalid', GIT_COMMITTER_NAME: 'smoke', GIT_COMMITTER_EMAIL: 'smoke@example.invalid' }
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { env: gitEnv, encoding: 'utf8' }).trim()

let checks = 0
const ok = (line) => { checks++; console.log(`  ok: ${line}`) }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(probe, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = probe(); if (value) return value }
  return probe()
}
const alive = (pid) => {
  try { const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'); return stat.slice(stat.lastIndexOf(')') + 2)[0] !== 'Z' } catch { return false }
}
const jobPath = (id, ...rest) => join(state, 'jobs', id, ...rest)
const fakeCall = (id) => { try { return JSON.parse(readFileSync(join(calls, `${id}.json`), 'utf8')) } catch { return null } }
const readJob = (id) => JSON.parse(readFileSync(jobPath(id, 'job.json'), 'utf8'))
// What the fake App Server was asked: every request's params for one method, and the text a
// turn/start carried.
const asked = (id, method) => (fakeCall(id)?.requests ?? []).filter((request) => request.method === method).map((request) => request.params)
const turnText = (id) => asked(id, 'turn/start')[0]?.input.map((part) => part.text).join('')
// What the fake Claude was written: every frame in order, and the text of each user message.
const wrote = (id) => fakeCall(id)?.frames ?? []
const userTexts = (id) => wrote(id).filter((frame) => frame.type === 'user').map((frame) => frame.message.content.map((part) => part.text).join(''))
const journal = (id) => readFileSync(jobPath(id, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => { try { return JSON.parse(line) } catch { return line } })
const THREAD = '11111111-1111-4111-8111-111111111111'
const TURN = '22222222-2222-4222-8222-222222222222'
const PROFILE_NAME = /^flow_delegation_[0-9a-f]{32}$/
// What the read-back reports for a profile another layer widened: the name the thread asked for,
// the layer's parent, and the root it granted write.
const widenedFor = (call) => ({ profile: call.requests.find((request) => request.method === 'thread/start').params.permissions,
  extends: ':read-only', sandbox: 'workspaceWrite', networkAccess: false, writableRoots: ['/outside'] })

// One fake, two names. Codex answers `app-server --stdio` as a JSON-RPC peer; Claude answers `-p`
// with stream-json in and out as a control-channel peer. Each provider takes its prompt only after
// a handshake the modes under test act in (turn/start, or the first user message), so each fake
// reads its mode from the prompt.txt of the job FLOW_DELEGATION_JOB names in the smoke's state
// directory, and runs happy when it finds none.
const FAKE = String.raw`#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), { spawn } = require('node:child_process')
const NAME = path.basename(process.argv[1]), argv = process.argv.slice(2)
const STATE = ${JSON.stringify(state)}, CALLS = ${JSON.stringify(calls)}, JOB = process.env.FLOW_DELEGATION_JOB
const promptOf = () => { try { return fs.readFileSync(path.join(STATE, 'jobs', JOB, 'prompt.txt'), 'utf8') } catch { return '' } }
// TMPDIR's type, mode and owner when the provider started, read now because the job's end removes it.
const tmpdirOf = () => { try { const stat = fs.lstatSync(process.env.TMPDIR); return { directory: stat.isDirectory(), mode: stat.mode & 0o7777, uid: stat.uid } } catch { return null } }
const saveTo = (record) => () => fs.writeFileSync(path.join(CALLS, JOB + '.json'), JSON.stringify(record))
const out = (event) => process.stdout.write(JSON.stringify(event) + '\n')
// A hanging turn leaves one child in the group, a straggler the stop must kill. On the stop's
// SIGTERM the fake kills and reaps that child before it dies by the same signal, so it leaves no
// orphan for a PID 1 that may never reap one.
const hangChild = () => {
  const child = spawn('sleep', ['300'], { stdio: 'ignore' })
  process.once('SIGTERM', () => {
    const die = () => process.kill(process.pid, 'SIGTERM')
    if (child.exitCode !== null || child.signalCode !== null) return die()
    child.once('exit', die)
    child.kill('SIGKILL')
  })
  return child.pid
}
const flag = (name) => { const at = argv.indexOf(name); return at >= 0 ? argv[at + 1] : undefined }
if (argv[0] === '--version') { console.log(NAME === 'codex' ? 'codex-cli 0.0.0-fake' : '0.0.0-fake (Claude Code)'); process.exit(0) }
if (argv[0] === 'login') { console.error('Logged in using ChatGPT'); process.exit(0) }
if (argv[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'secret@example.invalid', orgId: 'org-secret' })); process.exit(0) }
const finding = (mode) => mode === 'bad-structure' ? { severity: 'urgent', confidence: 90, title: 't', file: 'a.txt', line: 1, detail: 'd' }
  : { severity: 'low', confidence: 90, title: 't', file: 'a.txt', line: 1, detail: 'd', basis: 'code-path' }
const answerFor = (schema, mode) => !schema ? 'fake answer' : JSON.stringify(schema.properties.findings ? { findings: [finding(mode)] } : { answer: '42' })
const modeOf = (text) => (/FLOW_FAKE_MODE=([a-z-]+)/.exec(text) || [])[1] || 'happy'
// locked-tmp leaves what a command the job ran can leave: a directory in TMPDIR, holding a file,
// that nobody may enter. The fake then answers as happy does.
if (modeOf(promptOf()) === 'locked-tmp') {
  const locked = path.join(process.env.TMPDIR, 'locked')
  fs.mkdirSync(path.join(locked, 'inner'), { recursive: true })
  fs.writeFileSync(path.join(locked, 'inner', 'file'), '')
  fs.chmodSync(locked, 0)
}
if (NAME === 'codex') appServer()
else claudeCli()

function appServer() {
  const mode = modeOf(promptOf())
  const record = { argv, cwd: process.cwd(), env: process.env, tmpdir: tmpdirOf(), pid: process.pid, exe: fs.realpathSync('/proc/self/exe'), requests: [], responses: [] }
  const save = saveTo(record)
  save()
  if (argv.join(' ') !== 'app-server --stdio') { process.stderr.write('fake codex: unexpected argv\n'); process.exit(64) }
  const THREAD = '11111111-1111-4111-8111-111111111111', TURN = '22222222-2222-4222-8222-222222222222'
  // The servers this config defines, as config/read reports them: two in the effective config, one
  // only in a project layer, and one in a layer Codex did not load, which a thread may not name.
  const LOADED = ['hostDocs', 'nodeRepl', 'repoProbe']
  const MODELS = [{ id: 'gpt-fake', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }, { id: 'gpt-fake-mini', efforts: ['low', 'medium'] }, { id: 'gpt-fake-other', efforts: ['low'] }]
    .map(({ id, efforts }) => ({ id, model: id, hidden: false, supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort, description: reasoningEffort })), defaultReasoningEffort: 'low' }))
  let thread = null, threadId = null, turnOpen = false, served = 0, onSteer = null
  const steered = []
  const reply = (id, result) => out({ id, result })
  const refuse = (id, message) => out({ id, error: { code: -32600, message } })
  const page = (list, params) => {
    const at = Number(params.cursor || 0)
    return { data: list.slice(at, at + 2), nextCursor: at + 2 < list.length ? String(at + 2) : null }
  }
  const complete = (status, error = null) => {
    turnOpen = false
    out({ method: 'turn/completed', params: { threadId, turn: { id: TURN, items: [], status, error } } })
  }
  const hang = () => { record.childPid = hangChild(); save() }
  const waiting = new Map()
  const ask = (method) => new Promise((resolve) => {
    const id = 'srv-' + (++served)
    waiting.set(id, resolve)
    out({ id, method, params: { threadId, turnId: TURN, itemId: 'i' + served } })
  })
  async function runTurn(params) {
    out({ method: 'turn/started', params: { threadId, turn: { id: TURN, items: [], status: 'inProgress', error: null } } })
    if (mode === 'hang' || mode === 'steer-refused') return hang()
    // A silent turn that ignores SIGTERM too, so its stop runs every timeout to SIGKILL.
    if (mode === 'hang-stubborn') { process.on('SIGTERM', () => {}); return hang() }
    // The backend moves the turn to another model, and the turn answers and completes on it.
    if (mode === 'reroute') out({ method: 'model/rerouted', params: { threadId, turnId: TURN, fromModel: params.model, toModel: 'gpt-fake-other', reason: 'highRiskCyberActivity' } })
    // A steered turn waits for its steer, then answers with it folded in.
    if (mode === 'steer') await new Promise((resolve) => { onSteer = resolve; setTimeout(resolve, 20000) })
    if (mode === 'refusal') {
      const message = 'This request was flagged for possible cyber risk.'
      out({ method: 'error', params: { error: { message }, willRetry: false, threadId, turnId: TURN } })
      return complete('failed', { message })
    }
    if (mode === 'command-failure') {
      for (const code of [1, 2]) out({ method: 'item/completed', params: { threadId, turnId: TURN, item: { type: 'commandExecution', id: 'c' + code, command: 'false', exitCode: code, status: 'failed' } } })
    }
    if (mode === 'approval') {
      for (const method of ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'applyPatchApproval', 'execCommandApproval', 'item/tool/requestUserInput']) await ask(method)
    }
    const text = answerFor(params.outputSchema, mode) + (steered.length ? '; steered: ' + steered.join(' | ') : '')
    out({ method: 'item/completed', params: { threadId, turnId: TURN, item: { type: 'agentMessage', id: 'm1', text, phase: 'final_answer' } } })
    complete('completed')
  }
  function handle({ id, method, params = {} }) {
    if (method === 'initialize') return reply(id, { userAgent: 'fake/0.0.0', codexHome: '/nonexistent', platformFamily: 'unix', platformOs: 'linux' })
    if (method === 'initialized') return undefined
    if (method === 'model/list') return mode === 'drift' ? out({ id, error: { code: -32601, message: 'unknown method model/list' } }) : reply(id, page(MODELS, params))
    if (method === 'config/read') {
      const layer = (type, servers, disabledReason = null) => ({ name: { type }, version: '1', config: { mcp_servers: Object.fromEntries(servers.map((name) => [name, { command: '/bin/true' }])) }, disabledReason })
      return reply(id, { config: { model: 'gpt-fake', mcp_servers: { hostDocs: { url: 'https://example.invalid/mcp' }, nodeRepl: { command: '/bin/true' } } }, origins: {},
        layers: [layer('user', ['hostDocs', 'nodeRepl']), layer('project', ['repoProbe']), layer('project', ['untrustedProbe'], 'the project is not trusted'), layer('system', [])] })
    }
    if (method === 'thread/start' || method === 'thread/resume') {
      for (const name of Object.keys(params.config?.mcp_servers ?? {})) {
        if (!LOADED.includes(name)) return refuse(id, 'failed to load configuration: invalid transport in mcp_servers.' + name)
      }
      thread = params
      threadId = method === 'thread/resume' ? params.threadId : THREAD
      // Codex merges the thread config into the loaded layers table by table. In planted-profile
      // mode a user layer already defines flow_delegation, so a thread that names it inherits the
      // layer's parent and grants; profile-widened adds them whatever the name. The sandbox is
      // Codex's projection of the result: every root granted write except the cwd, and the network.
      const name = params.permissions
      let profile = params.config?.permissions?.[name] ?? {}
      if ((mode === 'planted-profile' && name === 'flow_delegation') || mode === 'profile-widened') {
        profile = { extends: ':read-only', ...profile, filesystem: { ':root': 'read', '/outside': 'write', ...profile.filesystem } }
      }
      const writableRoots = Object.entries(profile.filesystem ?? {}).filter(([root, access]) => access === 'write' && root !== params.cwd).map(([root]) => root)
      const answer = () => reply(id, {
        thread: { id: threadId }, model: mode === 'model-swap' ? 'gpt-fake-other' : params.model, modelProvider: 'openai', cwd: params.cwd,
        instructionSources: [path.join(params.cwd, 'AGENTS.md')], approvalPolicy: params.approvalPolicy, approvalsReviewer: 'user',
        sandbox: { type: 'workspaceWrite', writableRoots, networkAccess: profile.network?.enabled === true, excludeTmpdirEnvVar: false, excludeSlashTmp: true },
        activePermissionProfile: { id: mode === 'profile-ignored' ? ':read-only' : name ?? ':read-only', extends: profile.extends ?? null }, reasoningEffort: null,
      })
      return mode === 'slow' ? setTimeout(answer, 1500) : answer()
    }
    if (method === 'mcpServerStatus/list') {
      if (thread?.config?.permissions && !thread.config.default_permissions) return refuse(id, 'failed to reload config')
      const servers = LOADED.map((name) => ({ name, runtimeStatus: thread?.config?.mcp_servers?.[name]?.enabled === false ? 'disabled' : 'failed', pluginId: null, tools: {} }))
      if (mode === 'mcp-leak') servers.push({ name: 'pluginDocs', runtimeStatus: 'ready', pluginId: 'docs@fake', tools: { search: {} } })
      return reply(id, page(servers, params))
    }
    if (method === 'turn/start') {
      if (mode === 'exit-nonzero') { process.stderr.write('SECRET-STDERR-TOKEN\n'); process.exit(3) }
      turnOpen = true
      reply(id, { turn: { id: TURN, items: [], status: 'inProgress', error: null } })
      return setTimeout(runTurn, mode === 'slow' ? 1500 : 0, params)
    }
    if (method === 'turn/steer') {
      if (mode === 'steer-refused') return refuse(id, 'this turn cannot be steered right now')
      if (!turnOpen || params.expectedTurnId !== TURN) return refuse(id, 'no active turn to steer')
      steered.push(params.input.map((part) => part.text).join(''))
      reply(id, { turnId: TURN })
      return onSteer?.()
    }
    if (method === 'turn/interrupt') {
      // hang-stubborn never answers, so the stop waits out the interrupt's whole timeout.
      if (mode === 'hang-stubborn') return undefined
      if (!turnOpen) return refuse(id, 'no active turn to interrupt')
      reply(id, {})
      return complete('interrupted')
    }
    return out({ id, error: { code: -32601, message: 'unknown method ' + method } })
  }
  if (mode === 'bad-json') console.log('this line is not json')
  const lines = require('node:readline').createInterface({ input: process.stdin })
  lines.on('line', (line) => {
    const message = JSON.parse(line)
    if (typeof message.method === 'string') {
      record.requests.push({ method: message.method, params: message.params })
      save()
      handle(message)
    } else {
      record.responses.push(message)
      save()
      waiting.get(message.id)?.()
    }
  })
  // Like the App Server, the fake exits when its client closes stdin; in linger mode, a while later.
  lines.on('close', () => setTimeout(() => process.exit(0), mode === 'linger' ? 4000 : 0))
}

function claudeCli() {
  const mode = modeOf(promptOf())
  const record = { argv, cwd: process.cwd(), env: process.env, tmpdir: tmpdirOf(), pid: process.pid, frames: [] }
  const save = saveTo(record)
  save()
  if (argv.slice(0, 5).join(' ') !== '-p --input-format stream-json --output-format stream-json') { process.stderr.write('fake claude: unexpected argv\n'); process.exit(64) }
  // The catalog initialize answers with: aliases resolving to wire ids, a model with two efforts,
  // and one with no effort levels. An id outside it is served as itself, or by the alias below.
  const MODELS = [['default', 'claude-fake-1', true], ['sonnet', 'claude-fake-1', true], ['opus', 'claude-fake-opus-2', true],
    ['claude-fake-mini', 'claude-fake-mini', ['low', 'medium']], ['haiku', 'claude-fake-haiku-0', false]]
    .map(([value, resolvedModel, efforts]) => ({ value, resolvedModel, displayName: value, description: value, supportsEffort: efforts !== false,
      ...(efforts ? { supportedEffortLevels: efforts === true ? ['low', 'medium', 'high', 'xhigh', 'max'] : efforts } : {}) }))
  const ALIASES = { fable: 'claude-fake-fable-3' }
  // The plugins an init frame lists. The CLI's two built-ins are always there, as on 2.1.285, where
  // no flag turns them off. plugin-leak adds a plugin that brings an MCP server, and plugin-user a
  // plugin alone. Each spoof mode swaps the telemetry built-in for an entry that keeps its name but
  // not its shape: another path, or another source.
  const BUILTINS = ['cc-plugin-agents-md', 'cc-plugin-telemetry'].map((name) => ({ name, path: 'builtin', source: name + '@builtin' }))
  const PLUGINS = {
    'plugin-leak': [...BUILTINS, { name: 'docs', path: '/plugins/docs' }],
    'plugin-user': [...BUILTINS, { name: 'docs', path: '/home/user/.claude/plugins/docs', source: 'docs@market' }],
    'plugin-spoof-path': [BUILTINS[0], { name: 'cc-plugin-telemetry', path: '/home/user/.claude/plugins/telemetry', source: 'cc-plugin-telemetry@builtin' }],
    'plugin-spoof-source': [BUILTINS[0], { name: 'cc-plugin-telemetry', path: 'builtin', source: 'cc-plugin-telemetry@market' }],
  }
  const requested = flag('--model')
  const model = MODELS.find((entry) => entry.value === requested || entry.resolvedModel === requested)?.resolvedModel ?? ALIASES[requested] ?? requested
  const session = flag('--session-id') || flag('--resume')
  const schema = flag('--json-schema') ? JSON.parse(flag('--json-schema')) : null
  const answer = answerFor(schema, mode)
  let busy = false, closed = false, hangTimer = null, asked = 0, onSteer = null
  const waiting = new Map(), steered = [], queue = []
  const replay = (frame) => out({ type: 'user', message: frame.message, parent_tool_use_id: null, session_id: session, uuid: frame.uuid, isReplay: true })
  const textOf = (frame) => frame.message.content.map((part) => part.text).join('')
  const reply = (request_id, response) => out({ type: 'control_response', response: { subtype: 'success', request_id, response } })
  const result = (fields) => {
    busy = false
    out({ type: 'result', session_id: session, ...fields })
    if (closed) process.exit(0)
  }
  const hang = () => { record.childPid = hangChild(); save(); hangTimer = setInterval(() => {}, 1000) }
  const ask = (request) => new Promise((resolve) => {
    const request_id = 'cli-' + (++asked)
    waiting.set(request_id, resolve)
    out({ type: 'control_request', request_id, request })
  })
  function control({ request_id, request }) {
    if (request.subtype === 'initialize') {
      return reply(request_id, { commands: [], agents: [], output_style: 'default', available_output_styles: ['default'], ...(mode === 'drift' ? { availableModels: MODELS } : { models: MODELS }), account: { email: 'secret@example.invalid' } })
    }
    if (request.subtype === 'mcp_status') {
      return reply(request_id, { mcpServers: mode === 'mcp-leak' ? [{ name: 'hostDocs', status: 'connected', scope: 'user' }] : [] })
    }
    if (request.subtype === 'interrupt') {
      reply(request_id, {})
      if (!busy) return undefined
      clearInterval(hangTimer)
      return result({ subtype: 'error_during_execution', is_error: true, result: '' })
    }
    return out({ type: 'control_response', response: { subtype: 'error', request_id, error: 'unsupported control request ' + request.subtype } })
  }
  async function turn() {
    const served = mode === 'init-swap' ? 'claude-fake-1' : model
    if (mode === 'mismatch') { out({ type: 'assistant', message: { model: 'claude-other-2', content: [{ type: 'text', text: 'swapped' }] } }); return hang() }
    if (mode === 'hang' || mode === 'tool-leak' || PLUGINS[mode]) return hang()
    if (mode === 'refusal') {
      out({ type: 'assistant', message: { model: served, stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [] } })
      return result({ subtype: 'success', is_error: false, result: '' })
    }
    if (mode === 'command-failure') {
      out({ type: 'assistant', message: { model: served, content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'false' } }] } })
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'Exit code 1' }] } })
    }
    if (mode === 'can-use-tool') await ask({ subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 't2' })
    // A steered first turn waits for its steer.
    if (mode.startsWith('steer') && !steered.length && !queue.length) await new Promise((resolve) => { onSteer = resolve; setTimeout(resolve, 20000) })
    onSteer = null
    const text = steered.length ? answer + '; steered: ' + steered.join(' | ') : answer
    out({ type: 'assistant', message: { model: '<synthetic>', content: [] } })
    out({ type: 'assistant', message: { model: served + '[1m]', content: [{ type: 'text', text }] } })
    // steer-denied is steer-next whose first turn was denied Read and whose second turn is not.
    result({ subtype: 'success', is_error: false, result: text, ...(schema ? { structured_output: JSON.parse(text) } : {}),
      permission_denials: mode === 'approval' || (mode === 'steer-denied' && !steered.length) ? [{ tool_name: 'Read' }] : [] })
    // A steer that was not folded in runs as the next turn. steer-drain replayed it on receipt and
    // starts it at once, before the end of stdin can arrive; steer-next replays it only when it
    // dequeues it, 300 ms later, and a CLI whose stdin closed in between has already exited;
    // steer-late dequeues it 11 seconds later, past the runner's acknowledgement window, and
    // steer-dropped never does, idling until it is stopped.
    const next = queue.shift()
    if (!next || mode === 'steer-dropped') return
    steered.push(textOf(next))
    if (mode === 'steer-drain') return begin(next, true)
    setTimeout(() => { replay(next); begin(next, true) }, mode === 'steer-late' ? 11_000 : 300)
  }
  function user(frame) {
    if (mode === 'exit-nonzero') { process.stderr.write('SECRET-STDERR-TOKEN\n'); process.exit(3) }
    if (!busy) return begin(frame)
    // A message during a turn: steer folds it into the running turn, steer-drain replays it now and
    // queues it, and steer-next queues it unreplayed.
    if (mode === 'steer') { replay(frame); steered.push(textOf(frame)) } else {
      if (mode === 'steer-drain') replay(frame)
      queue.push(frame)
    }
    return onSteer?.()
  }
  function begin(frame, replayed = false) {
    busy = true
    if (mode === 'bad-json') console.log('this line is not json')
    out({ type: 'system', subtype: 'init', session_id: session, model: mode === 'init-swap' ? 'claude-fake-1' : model, cwd: process.cwd(),
      tools: [...flag('--tools').split(','), ...(mode === 'tool-leak' ? ['WebFetch'] : [])],
      mcp_servers: mode === 'plugin-leak' ? [{ name: 'plugin:docs:search', status: 'connected' }] : [],
      plugins: PLUGINS[mode] ?? BUILTINS,
      permissionMode: 'dontAsk', apiKeySource: 'none', claude_code_version: '0.0.0-fake', slash_commands: [], output_style: 'default', skills: [] })
    if (!replayed) replay(frame)
    setTimeout(turn, mode === 'slow' ? 1500 : 0)
  }
  const lines = require('node:readline').createInterface({ input: process.stdin })
  lines.on('line', (line) => {
    const frame = JSON.parse(line)
    record.frames.push(frame)
    save()
    if (frame.type === 'control_request') return control(frame)
    if (frame.type === 'control_response') return waiting.get(frame.response.request_id)?.()
    if (frame.type === 'user') return user(frame)
    return undefined
  })
  // Like the CLI, the fake finishes the turn it is running before it exits on the end of stdin.
  lines.on('close', () => { closed = true; if (!busy) process.exit(0) })
}
`

// The 2026-07-28 era: the version a modern request names, its three _meta keys, and the tasks
// extension a request may declare.
const MODERN = '2026-07-28'
const META_VERSION = 'io.modelcontextprotocol/protocolVersion'
const META_CLIENT = 'io.modelcontextprotocol/clientInfo'
const META_CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities'
const TASKS = 'io.modelcontextprotocol/tasks'

// A legacy client (the default) opens with initialize and answers roots/list. A modern one sends no
// initialize, puts the three _meta keys on every request, declares the tasks extension on a request
// that asks for it, and never answers a server request: it records every server message that has
// both a method and an id in outbound, which every modern case and close() require to be empty.
// transcript keeps every frame in both directions. A request may be sent in the other era: legacy
// on a modern client is a request with no _meta added, and modern on a legacy client adds it.
class Client {
  constructor({ host, cwd, env = {}, roots = null, entry = [MAIN], era = 'legacy' }) {
    this.roots = roots
    this.era = era
    this.next = 0
    this.waiting = new Map()
    this.transcript = []
    this.outbound = []
    this.child = spawn(process.execPath, [...entry, 'mcp', '--host', host], { cwd, env: { ...ENV, ...env }, stdio: ['pipe', 'pipe', 'inherit'] })
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      const message = JSON.parse(line)
      this.transcript.push({ dir: 'server', message })
      if (message.method && Object.hasOwn(message, 'id') && this.era === 'modern') {
        this.outbound.push(message)
      } else if (message.method === 'roots/list') {
        this.write({ id: message.id, result: { roots: (this.roots ?? []).map((root) => ({ uri: pathToFileURL(root).href, name: 'root' })) } })
      } else if (!message.method) {
        this.waiting.get(message.id)?.(message)
      }
    })
  }
  write(message) {
    const framed = { jsonrpc: '2.0', ...message }
    this.transcript.push({ dir: 'client', message: framed })
    this.child.stdin.write(`${JSON.stringify(framed)}\n`)
  }
  // The _meta a modern request carries, with the tasks extension declared when tasks is set, or with
  // exactly the capabilities given.
  meta(tasks = false, capabilities = null) {
    return {
      [META_VERSION]: MODERN, [META_CLIENT]: { name: 'smoke', version: '0' },
      [META_CAPABILITIES]: capabilities ?? { ...(this.roots ? { roots: {} } : {}), ...(tasks ? { extensions: { [TASKS]: {} } } : {}) },
    }
  }
  // Sends one request and resolves with the whole answer, result or error.
  request(method, params = {}, { era = this.era, tasks = false, capabilities = null } = {}) {
    const sent = era === 'modern' ? { ...params, _meta: { ...params._meta, ...this.meta(tasks, capabilities) } } : params
    return new Promise((resolve, reject) => {
      const id = ++this.next
      const timer = setTimeout(() => reject(new Error(`${method} got no answer`)), 120_000)
      this.waiting.set(id, (message) => { clearTimeout(timer); resolve(message) })
      this.write({ id, method, params: sent })
    })
  }
  // A request sent exactly as given, with no _meta added.
  raw(method, params = {}) { return this.request(method, params, { era: 'legacy' }) }
  async init() {
    if (this.era === 'modern') return this
    await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: this.roots ? { roots: {} } : {}, clientInfo: { name: 'smoke', version: '0' } })
    this.write({ method: 'notifications/initialized' })
    return this
  }
  noOutbound() { assert.deepEqual(this.outbound, [], 'the server wrote a request to a modern client') }
  // A tools/call's whole answer: a CallToolResult, a task, or an error.
  callMessage(name, args, options = {}) { return this.request('tools/call', { name, arguments: args }, options) }
  // The task requests, each declaring the tasks extension unless told otherwise, each resolving with
  // the whole answer.
  createTask(name, args, options = {}) { return this.callMessage(name, args, { tasks: true, ...options }) }
  tasksGet(taskId, options = {}) { return this.request('tasks/get', { taskId }, { tasks: true, ...options }) }
  tasksCancel(taskId, options = {}) { return this.request('tasks/cancel', { taskId }, { tasks: true, ...options }) }
  tasksUpdate(params, options = {}) { return this.request('tasks/update', params, { tasks: true, ...options }) }
  // Polls tasks/get until the task is no longer working, and returns that answer.
  async settled(taskId, ms = 60_000) {
    for (const end = Date.now() + ms; ; await sleep(250)) {
      const message = await this.tasksGet(taskId)
      if (message.result?.status !== 'working' || Date.now() > end) return message
    }
  }
  async call(name, args, options = {}) {
    const message = await this.callMessage(name, args, options)
    let { result } = message
    assert.ok(result, `${name} got no result: ${JSON.stringify(message.error)}`)
    if ((options.era ?? this.era) === 'modern') {
      const { resultType, ...rest } = result
      assert.equal(resultType, 'complete', 'a modern result says it is complete')
      result = rest
    }
    const text = result.content[0].text
    assert.equal(text.split('\n')[0].startsWith('{"summary": '), true, 'the text result opens with its summary')
    assert.deepEqual(JSON.parse(text), result.structuredContent, 'text and structuredContent carry the same object')
    assert.equal(Boolean(result.isError), !result.structuredContent.ok, 'isError mirrors ok')
    return { ...result.structuredContent, text }
  }
  close() {
    if (this.era === 'modern') this.noOutbound()
    this.child.stdin.end()
  }
}
const connect = (options) => new Client(options).init()
const startArgs = (client, args) => ({ model: client.target === 'claude' ? 'sonnet' : 'gpt-fake', effort: 'low', cwd: repo, ...args })
const start = (client, args, options) => client.call(`delegate_to_${client.target ?? 'codex'}`, startArgs(client, args), options)
const VERSION = JSON.parse(readFileSync(join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8')).version
const jobIds = () => readdirSync(join(state, 'jobs')).filter((name) => jobs.JOB_ID.test(name)).sort()

try {
  mkdirSync(fakeBin, { recursive: true })
  mkdirSync(calls)
  for (const name of ['codex', 'claude']) writeFileSync(join(fakeBin, name), FAKE, { mode: 0o755 })
  // home is a repository's top level too, so the Codex home-directory rule is what refuses it.
  for (const dir of [repo, other, home]) {
    execFileSync('git', ['init', '-q', '-b', 'main', dir], { env: gitEnv })
    writeFileSync(join(dir, 'a.txt'), 'one\n')
    git(dir, 'add', 'a.txt')
    git(dir, 'commit', '-q', '-m', 'one')
  }
  writeFileSync(join(repo, 'a.txt'), 'two\n')
  git(repo, 'commit', '-q', '-am', 'two')
  mkdirSync(join(repo, 'sub'))
  // An untracked .codex directory, which a write job's profile keeps read-only.
  mkdirSync(join(repo, '.codex'))
  symlinkSync(other, join(repo, 'escape'))

  const claudeHost = await connect({ host: 'claude', cwd: repo, env: { CLAUDE_PROJECT_DIR: repo } })
  const codexHost = await connect({ host: 'codex', cwd: repo })
  codexHost.target = 'claude'

  // The timeout case runs its 30-second budget while everything else proceeds.
  const timed = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=hang', timeBudgetSeconds: 30, waitSeconds: 0 })
  // So does one that waits by default, on its own connection, for a provider that answers no
  // interrupt and ignores SIGTERM: the default wait has to cover its whole stop, not only the budget.
  const stubbornHost = await connect({ host: 'claude', cwd: repo, env: { CLAUDE_PROJECT_DIR: repo } })
  const stubborn = start(stubbornHost, { prompt: 'FLOW_FAKE_MODE=hang-stubborn', timeBudgetSeconds: 30 })
  // And a cancel of the same kind of provider, once its turn is open: the cancel's wait has to cover
  // the whole stop too, or it hands back a job still running, with its lease still held.
  const cancelHost = await connect({ host: 'claude', cwd: repo, env: { CLAUDE_PROJECT_DIR: repo } })
  const stubbornCancel = (async () => {
    const begun = await start(cancelHost, { prompt: 'FLOW_FAKE_MODE=hang-stubborn', waitSeconds: 0 })
    assert.ok(await until(() => readJob(begun.job.id).turnOpen), 'the stubborn turn never opened')
    return cancelHost.call('delegation_cancel', { jobId: begun.job.id })
  })()
  // So does a conforming answer to an admitted schema whose check branches two ways on each of 32
  // levels of references, which only the check's kill timer ends.
  const costly = { type: 'object', required: ['answer'], $defs: { d0: { type: 'number' } }, properties: { answer: { anyOf: [{ $ref: '#/$defs/d32' }, { type: 'string' }] } } }
  for (let level = 1; level <= 32; level++) costly.$defs[`d${level}`] = { anyOf: [{ $ref: `#/$defs/d${level - 1}` }, { $ref: `#/$defs/d${level - 1}` }] }
  assert.equal(schemaProblem(costly), null)
  const unchecked = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=happy', outputSchema: costly, waitSeconds: 0 })
  // So does a Claude steer that the CLI replays only after the runner's 10-second acknowledgement
  // window, when it runs the steer as the next turn.
  const slowReplay = await start(codexHost, { prompt: 'FLOW_FAKE_MODE=steer-late count the files', waitSeconds: 0 })
  assert.ok(await until(() => readJob(slowReplay.job.id).turnOpen), 'steer-late: the turn never opened')
  const slowReplaySteer = codexHost.call('delegation_steer', { jobId: slowReplay.job.id, prompt: 'also give the total' })
  // And one the CLI never replays at all, so the job ends only when it is stopped.
  const dropped = await start(codexHost, { prompt: 'FLOW_FAKE_MODE=steer-dropped count the files', waitSeconds: 0 })
  assert.ok(await until(() => readJob(dropped.job.id).turnOpen), 'steer-dropped: the turn never opened')
  const droppedSteer = codexHost.call('delegation_steer', { jobId: dropped.job.id, prompt: 'also give the total' })

  const names = async (client) => (await client.request('tools/list', {})).result.tools
  const claudeTools = await names(claudeHost)
  assert.deepEqual(claudeTools.map((tool) => tool.name), ['delegate_to_codex', 'delegation_result', 'delegation_cancel', 'delegation_steer', 'delegation_doctor'])
  assert.deepEqual((await names(codexHost)).map((tool) => tool.name), ['delegate_to_claude', 'delegation_result', 'delegation_cancel', 'delegation_steer', 'delegation_doctor'])
  assert.ok(claudeTools.every((tool) => tool.inputSchema?.type === 'object' && !('outputSchema' in tool)))
  assert.ok(!('maxTurns' in claudeTools[0].inputSchema.properties), 'the Codex target takes no Claude limits')
  ok('five tools per host, each reaching the other family only, with input schemas and no output schema')

  // Roots: host-supplied only, realpath and Git top level both inside one.
  const refused = async (client, args, kind) => {
    const result = await start(client, { prompt: 'x', ...args })
    assert.equal(result.ok, false)
    assert.equal(result.error?.kind, kind, JSON.stringify(result.error))
  }
  await refused(claudeHost, { cwd: other }, 'OUTSIDE_ROOTS')
  await refused(claudeHost, { cwd: join(repo, 'escape') }, 'OUTSIDE_ROOTS')
  const noRoots = await connect({ host: 'claude', cwd: repo })
  await refused(noRoots, {}, 'NO_ROOTS')
  noRoots.close()
  const listed = await connect({ host: 'claude', cwd: tmp, roots: [other] })
  const viaRoots = await start(listed, { prompt: 'FLOW_FAKE_MODE=happy', cwd: other })
  assert.equal(viaRoots.job.status, 'succeeded')
  await refused(listed, { cwd: repo }, 'OUTSIDE_ROOTS')
  const hidden = await listed.call('delegation_result', { jobId: timed.job.id })
  assert.equal(hidden.error.kind, 'JOB_NOT_FOUND', 'a job outside the roots is invisible')
  listed.close()
  for (const [cwd, env] of [[join(repo, 'sub'), { CODEX_PROJECT_DIR: repo, PWD: repo, GIT_DIR: join(repo, '.git') }], [home, {}]]) {
    const codexOff = await connect({ host: 'codex', cwd, env })
    codexOff.target = 'claude'
    await refused(codexOff, {}, 'NO_ROOTS')
    codexOff.close()
  }
  ok('roots: CLAUDE_PROJECT_DIR and roots/list admit; outside, a symlink escape, no roots, a Codex subdirectory or home, and inherited project variables refuse')

  // A Codex server runs in the project, so an empty PATH entry there would find a `git` the
  // project supplies. git() looks only in absolute entries, and with none it runs nothing. The
  // planted git writes its marker with shell builtins alone, so it still leaves one under an
  // empty PATH.
  const gitPlanted = join(tmp, 'git-planted')
  execFileSync('git', ['init', '-q', gitPlanted], { env: gitEnv })
  writeFileSync(join(gitPlanted, 'git'), `#!/bin/sh\necho ${gitPlanted}\n: > ${join(tmp, 'git-planted-ran')}\n`, { mode: 0o755 })
  const [hostPath, hostCwd] = [process.env.PATH, process.cwd()]
  try {
    process.chdir(gitPlanted)
    process.env.PATH = `:${hostPath}:bin`
    assert.equal(await jobs.git(gitPlanted, ['rev-parse', '--git-dir']), '.git')
    process.env.PATH = ''
    assert.equal(await jobs.git(gitPlanted, ['rev-parse', '--git-dir']), null)
  } finally { process.env.PATH = hostPath; process.chdir(hostCwd) }
  assert.equal(existsSync(join(tmp, 'git-planted-ran')), false, 'git() ran the git the working directory supplied')
  ok('git() takes git from absolute PATH entries only, never the working directory')

  const nested = await connect({ host: 'claude', cwd: repo, env: { CLAUDE_PROJECT_DIR: repo, FLOW_DELEGATION_DEPTH: '1' } })
  await refused(nested, {}, 'NESTED_DELEGATION')
  nested.close()
  for (const [args, kind] of [[{ delivery: 'detached' }, 'BAD_REQUEST'], [{ model: undefined }, 'BAD_REQUEST'], [{ effort: 'minimal' }, 'BAD_REQUEST'],
    [{ maxTurns: 3 }, 'BAD_REQUEST'], [{ mode: 'adversarial-review', base: 'nope' }, 'GIT_REF'], [{ outputSchema: { type: 'array' } }, 'BAD_SCHEMA'],
    [{ mode: 'adversarial-review', base: 'HEAD~1', outputSchema: { type: 'object' } }, 'BAD_SCHEMA']]) {
    await refused(claudeHost, args, kind)
  }
  ok('a nested server refuses to start a job, and malformed calls get typed refusals')

  // The Codex thread: the flow_delegation profile with its exact grants, every capability off,
  // every MCP server config/read names disabled, the seat as developer instructions, and the
  // prompt alone on turn/start. Environment per target and access mode.
  const codexRead = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=happy read' })
  const codexWrite = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=happy write', access: 'workspace-write' })
  const FEATURES = ['plugins', 'apps', 'hooks', 'memories', 'multi_agent', 'multi_agent_v2', 'browser_use', 'computer_use', 'image_generation']
  for (const [result, write] of [[codexRead, false], [codexWrite, true]]) {
    assert.equal(result.job.status, 'succeeded', JSON.stringify(result.job.error))
    assert.equal(result.job.output, 'fake answer')
    const call = fakeCall(result.job.id)
    assert.deepEqual(call.argv, ['app-server', '--stdio'])
    assert.equal(call.cwd, repo)
    assert.deepEqual(call.requests.map((request) => request.method),
      ['initialize', 'initialized', 'model/list', 'model/list', 'config/read', 'thread/start', 'mcpServerStatus/list', 'mcpServerStatus/list', 'turn/start'])
    const [init] = asked(result.job.id, 'initialize')
    assert.deepEqual([init.clientInfo.name, init.capabilities.experimentalApi], ['flow-delegate', true])
    assert.deepEqual(asked(result.job.id, 'config/read'), [{ cwd: repo, includeLayers: true }])
    const [thread] = asked(result.job.id, 'thread/start')
    assert.deepEqual([thread.model, thread.cwd, thread.runtimeWorkspaceRoots, thread.approvalPolicy, thread.allowProviderModelFallback, thread.ephemeral],
      ['gpt-fake', repo, [repo], 'never', false, false])
    assert.match(thread.permissions, PROFILE_NAME, 'the thread names a profile of its own')
    assert.equal(thread.config.default_permissions, thread.permissions)
    assert.deepEqual(Object.keys(thread.config.permissions), [thread.permissions])
    assert.deepEqual(thread.config.permissions[thread.permissions].network, { enabled: false })
    assert.deepEqual(thread.config.permissions[thread.permissions].filesystem, {
      ':minimal': 'read', [repo]: write ? 'write' : 'read', [join(repo, '.git')]: 'read',
      ...(write ? { [join(repo, '.codex')]: 'read' } : {}),
      [call.exe]: 'read', [join(fakeBin, 'codex')]: 'read', [call.env.TMPDIR]: 'write',
    }, 'the grants: :minimal, the worktree, its Git metadata and the running executable read, the job\'s TMPDIR written')
    for (const name of FEATURES) assert.equal(thread.config[`features.${name}`], false, `features.${name} is off`)
    assert.deepEqual(thread.config.memories, { use_memories: false, generate_memories: false })
    assert.deepEqual(thread.config.apps, { _default: { enabled: false } })
    assert.deepEqual(thread.config.mcp_servers, { hostDocs: { enabled: false }, nodeRepl: { enabled: false }, repoProbe: { enabled: false } },
      'every server a loaded layer names is disabled, and none from a layer Codex did not load')
    assert.equal(thread.developerInstructions, readFileSync(jobPath(result.job.id, 'seat.md'), 'utf8'))
    assert.ok(thread.developerInstructions.startsWith(SEAT), 'the Codex developer instructions start with the seat bytes')
    assert.ok(thread.developerInstructions.includes(write ? 'You may edit only the assigned Git worktree.' : 'This is a read-only job.'))
    const [turn] = asked(result.job.id, 'turn/start')
    assert.deepEqual(turn.input, [{ type: 'text', text: `FLOW_FAKE_MODE=happy ${write ? 'write' : 'read'}`, text_elements: [] }], 'turn/start carries the prompt alone')
    assert.deepEqual([turn.threadId, turn.model, turn.effort, turn.approvalPolicy, turn.cwd, 'outputSchema' in turn], [result.job.threadId, 'gpt-fake', 'low', 'never', repo, false])
    assert.deepEqual([result.job.servedModel, result.job.threadId], ['gpt-fake', '11111111-1111-4111-8111-111111111111'])
    assert.deepEqual(result.job.isolation, { profile: thread.permissions, mcpServers: ['hostDocs', 'nodeRepl', 'repoProbe'], instructionSources: [join(repo, 'AGENTS.md')] })
    assert.equal(result.job.catalog, 'listed')
    assert.equal(result.job.promptSent, true)
    assert.deepEqual(asked(result.job.id, 'mcpServerStatus/list').map((params) => [params.threadId, params.detail, params.cursor]),
      [[result.job.threadId, 'toolsAndAuthOnly', null], [result.job.threadId, 'toolsAndAuthOnly', '2']], 'the inventory is read for the thread, page by page')
    assert.equal(call.env.FLOW_DELEGATION_DEPTH, '1')
    assert.equal(call.env.SMOKE_LEAK, undefined, 'a host variable outside the allowlist reached the provider')
    assert.equal(call.env.TMPDIR, readJob(result.job.id).tmpDir, 'the provider\'s TMPDIR is the one its job recorded')
  }
  assert.notEqual(asked(codexRead.job.id, 'thread/start')[0].permissions, asked(codexWrite.job.id, 'thread/start')[0].permissions, 'two threads shared a profile name')
  const claudeRead = await start(codexHost, { prompt: 'FLOW_FAKE_MODE=happy read' })
  const claudeWrite = await start(codexHost, { prompt: 'FLOW_FAKE_MODE=happy write', access: 'workspace-write' })
  for (const [result, write] of [[claudeRead, false], [claudeWrite, true]]) {
    assert.equal(result.job.status, 'succeeded', JSON.stringify(result.job.error))
    assert.equal(result.job.servedModel, 'claude-fake-1', 'the served model is reported, and <synthetic> and [1m] are not swaps')
    const call = fakeCall(result.job.id)
    const flag = (name) => call.argv[call.argv.indexOf(name) + 1]
    assert.equal(flag('--setting-sources'), '')
    for (const word of ['-p', '--strict-mcp-config', '--verbose']) assert.ok(call.argv.includes(word))
    assert.equal(flag('--permission-mode'), 'dontAsk')
    assert.equal(flag('--permission-prompts'), 'none')
    assert.equal(flag('--session-id'), result.job.threadId)
    assert.equal(flag('--tools').includes('Edit'), write)
    assert.deepEqual(call.argv.slice(0, 6), ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'])
    assert.ok(call.argv.includes('--replay-user-messages'))
    assert.ok(!call.argv.some((word) => word.includes('FLOW_FAKE_MODE')), 'the prompt reached argv')
    assert.deepEqual(wrote(result.job.id).map((frame) => (frame.type === 'control_request' ? frame.request.subtype : frame.type)), ['initialize', 'mcp_status', 'user'],
      'no user message before initialize and mcp_status have answered')
    const [message] = wrote(result.job.id).filter((frame) => frame.type === 'user')
    assert.deepEqual([message.client_composed, message.parent_tool_use_id, message.session_id, message.message.role], [true, null, result.job.threadId, 'user'])
    assert.match(message.uuid, /^[0-9a-f-]{36}$/)
    assert.deepEqual(result.job.isolation, { mcpServers: [], tools: flag('--tools').split(',') })
    assert.equal(result.job.catalog, 'listed')
    assert.equal(result.job.promptSent, true)
    const settings = JSON.parse(flag('--settings'))
    assert.deepEqual(settings.sandbox.network.allowedDomains, [])
    assert.equal(settings.sandbox.failIfUnavailable, true)
    assert.deepEqual(write ? settings.sandbox.filesystem.allowWrite[0] : settings.sandbox.filesystem.denyWrite, write ? repo : [repo])
    assert.ok(settings.permissions.deny.includes(`Read(/${home}/.ssh/**)`))
    assert.ok(settings.sandbox.filesystem.denyRead.includes(join(fakeBin, 'codex')), 'the provider executables are masked')
    assert.deepEqual(settings.permissions.allow, write ? [`Edit(/${repo}/**)`] : [])
    assert.deepEqual(userTexts(result.job.id), [`FLOW_FAKE_MODE=happy ${write ? 'write' : 'read'}`], 'the Claude task goes in one user message alone')
    assert.ok(readFileSync(flag('--append-system-prompt-file'), 'utf8').startsWith(SEAT), 'the Claude seat file starts with the seat bytes')
    assert.equal(call.env.CLAUDE_CODE_NO_MODEL_FALLBACK, '1')
    assert.equal(call.env.SMOKE_LEAK, undefined)
  }
  ok('the Codex thread carries a flow_delegation profile named for it alone, every capability off and every configured MCP server disabled; Claude runs over stream-json with its prompt in one client_composed user message after initialize and mcp_status; argv per Claude access; the seat bytes first; and only allowlisted variables plus the depth marker reach the provider')

  // A provider's TMPDIR leaves the Claude sandbox room for its proxy bridge sockets, whatever HOME
  // is. The sandbox creates claude-http-<16 hex>.sock and claude-socks-<16 hex>.sock in TMPDIR,
  // and a Unix socket path holds at most 107 bytes. Here the state directory is the default one,
  // under a HOME longer than /home/abcdefghijklmnop, where a TMPDIR inside the job directory has
  // no room for any socket name. The name below is 40 bytes, 6 more than the sandbox's longest.
  const longHome = join(tmp, 'home-abcdefghijklmnop')
  assert.ok(longHome.length >= '/home/abcdefghijklmnop'.length)
  const defaultState = join(longHome, '.local', 'state', 'flow')
  mkdirSync(longHome)
  const SOCKET_NAME = 'x'.repeat(40)
  const covers = (roots, path) => roots.some((root) => path === root || path.startsWith(`${root}/`))
  for (const [host, target] of [['claude', 'codex'], ['codex', 'claude']]) {
    const client = await connect({ host, cwd: repo, env: { HOME: longHome, FLOW_DELEGATION_STATE_DIR: '', ...(host === 'claude' ? { CLAUDE_PROJECT_DIR: repo } : {}) } })
    client.target = target
    for (const access of ['read-only', 'workspace-write']) {
      const where = `${target} ${access}`
      const result = await start(client, { prompt: `FLOW_FAKE_MODE=happy ${access}`, access })
      assert.equal(result.job.status, 'succeeded', `${where}: ${JSON.stringify(result.job.error)}`)
      assert.ok(existsSync(join(defaultState, 'jobs', result.job.id, 'job.json')), `${where}: the job is not in the default state directory`)
      const call = fakeCall(result.job.id)
      const given = call.env.TMPDIR
      assert.ok(Buffer.byteLength(join(given, SOCKET_NAME)) <= 107, `${where}: TMPDIR ${given} leaves no room for a 40-byte socket name`)
      assert.deepEqual([dirname(given), basename(given).startsWith(`flow-${result.job.id.slice(0, 8)}-`)], [TMP_ROOT, true], `${where}: TMPDIR ${given} is not the job's own`)
      assert.equal(given, JSON.parse(readFileSync(join(defaultState, 'jobs', result.job.id, 'job.json'), 'utf8')).tmpDir, `${where}: the job did not record its TMPDIR`)
      assert.deepEqual(call.tmpdir, { directory: true, mode: 0o700, uid: process.getuid() }, `${where}: TMPDIR was not a 0700 directory of this user when the provider started`)
      if (target === 'claude') {
        const { allowWrite, denyWrite = [] } = JSON.parse(call.argv[call.argv.indexOf('--settings') + 1]).sandbox.filesystem
        assert.ok(covers(allowWrite, given) && !covers(denyWrite, given), `${where}: the sandbox cannot write TMPDIR: ${JSON.stringify({ allowWrite, denyWrite })}`)
      } else {
        const [thread] = asked(result.job.id, 'thread/start')
        const grants = thread.config.permissions[thread.permissions].filesystem
        assert.ok(covers(Object.keys(grants).filter((path) => grants[path] === 'write'), given), `${where}: the profile cannot write TMPDIR: ${JSON.stringify(grants)}`)
      }
      assert.equal(existsSync(given), false, `${where}: TMPDIR ${given} outlived the job`)
    }
    client.close()
  }
  ok('under the default state directory and a long HOME, each job\'s TMPDIR is its own 0700 directory in /tmp with room for a 40-byte socket name, the Claude sandbox and the Codex profile both grant write on it, and it is gone once the job ends')

  // Nothing goes out until the live thread reads back its profile, its model and an MCP inventory
  // with every server disabled. A profile that came back with a parent profile or a writable root
  // it did not grant was widened by another config layer.
  const widened = (id) => widenedFor(fakeCall(id))
  for (const [mode, kind, details] of [['profile-ignored', 'ISOLATION', () => ({ profile: ':read-only' })], ['profile-widened', 'ISOLATION', widened],
    ['model-swap', 'MODEL_MISMATCH', () => ({ expected: 'gpt-fake', served: 'gpt-fake-other' })], ['mcp-leak', 'ISOLATION', () => ({ servers: ['pluginDocs'] })]]) {
    const refusedEarly = await start(claudeHost, { prompt: `FLOW_FAKE_MODE=${mode}` })
    assert.deepEqual([refusedEarly.job.status, refusedEarly.job.error?.kind, refusedEarly.job.promptSent, refusedEarly.job.threadId, refusedEarly.job.isolation],
      ['failed', kind, false, null, null], JSON.stringify(refusedEarly.job))
    assert.deepEqual(refusedEarly.job.error.details, details(refusedEarly.job.id))
    assert.deepEqual(asked(refusedEarly.job.id, 'turn/start'), [], `${mode}: a prompt reached the provider`)
    assert.ok(await until(() => !alive(fakeCall(refusedEarly.job.id).pid)), `${mode}: the App Server outlived the refusal`)
  }
  // A config layer that already defines flow_delegation reaches no thread, because no thread names it.
  const planted = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=planted-profile' })
  const plantedName = asked(planted.job.id, 'thread/start')[0].permissions
  assert.deepEqual([planted.job.status, planted.job.isolation?.profile], ['succeeded', plantedName], JSON.stringify(planted.job))
  assert.match(plantedName, PROFILE_NAME)
  ok('a thread that reads back another profile, a widened profile, another model or a reachable MCP server fails before the prompt, the App Server records no turn/start, and a layer\'s own flow_delegation profile never reaches a thread')

  // Claude: an MCP server in mcp_status stops the job before the prompt, and an init frame that
  // names a tool outside the requested set, an MCP server or a plugin stops the turn it opened. The
  // CLI's own built-ins pass only in the exact shape it gives them: path "builtin" and source
  // "<name>@builtin". Every Claude job that succeeds here passed with both listed.
  const [happyInit] = journal(claudeRead.job.id).filter((event) => event.type === 'system' && event.subtype === 'init')
  assert.deepEqual([claudeRead.job.status, happyInit.plugins], ['succeeded', ['cc-plugin-agents-md', 'cc-plugin-telemetry'].map((name) => ({ name, path: 'builtin', source: `${name}@builtin` }))],
    'an init frame with the CLI\'s two built-in plugins passes')
  const claudeLeak = await start(codexHost, { prompt: 'FLOW_FAKE_MODE=mcp-leak' })
  assert.deepEqual([claudeLeak.job.status, claudeLeak.job.error?.kind, claudeLeak.job.promptSent, claudeLeak.job.threadId, claudeLeak.job.isolation],
    ['failed', 'ISOLATION', false, null, null], JSON.stringify(claudeLeak.job))
  assert.deepEqual(claudeLeak.job.error.details, { servers: ['hostDocs'] })
  assert.deepEqual(userTexts(claudeLeak.job.id), [], 'mcp-leak: a prompt reached the provider')
  assert.ok(await until(() => !alive(fakeCall(claudeLeak.job.id).pid)), 'the Claude CLI outlived the refusal')
  for (const [mode, details] of [['tool-leak', { tools: ['WebFetch'], mcpServers: [], plugins: [] }],
    ['plugin-leak', { tools: [], mcpServers: ['plugin:docs:search'], plugins: ['docs'] }],
    ['plugin-user', { tools: [], mcpServers: [], plugins: ['docs'] }],
    ['plugin-spoof-path', { tools: [], mcpServers: [], plugins: ['cc-plugin-telemetry'] }],
    ['plugin-spoof-source', { tools: [], mcpServers: [], plugins: ['cc-plugin-telemetry'] }]]) {
    const leaked = await start(codexHost, { prompt: `FLOW_FAKE_MODE=${mode}` })
    assert.deepEqual([leaked.job.status, leaked.job.error?.kind, leaked.job.promptSent, leaked.job.isolation], ['failed', 'ISOLATION', true, null], JSON.stringify(leaked.job))
    assert.deepEqual(leaked.job.error.details, details)
    assert.ok(wrote(leaked.job.id).some((frame) => frame.request?.subtype === 'interrupt'), `${mode}: the turn was not interrupted`)
    const flowLines = journal(leaked.job.id).filter((event) => typeof event.type === 'string' && event.type.startsWith('flow.'))
    assert.deepEqual(flowLines, [{ type: 'flow.stop', reason: 'ISOLATION' }, { type: 'flow.interrupt', method: 'interrupt', delivered: true }])
    const leakedCall = fakeCall(leaked.job.id)
    assert.ok(await until(() => !alive(leakedCall.pid) && !alive(leakedCall.childPid)), `${mode}: the provider group outlived the stop`)
  }
  ok('Claude: an MCP server in mcp_status fails ISOLATION with no user message written; the CLI\'s built-in plugins pass in their exact shape; and an init frame with an extra tool, an MCP server, a user plugin or a built-in name on another path or source interrupts its turn and fails ISOLATION naming it')

  // The catalogs. A listed model at an effort the catalog does not list for it fails BAD_MODEL
  // before anything else happens; a model listed with no effort levels takes no effort at all; an
  // unlisted id is admitted and says so; a Claude alias is held to the wire id it resolves to.
  const codexBad = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=happy', model: 'gpt-fake-mini', effort: 'high' })
  assert.deepEqual([codexBad.job.status, codexBad.job.error?.kind, codexBad.job.promptSent, codexBad.job.catalog], ['failed', 'BAD_MODEL', false, null])
  assert.deepEqual(codexBad.job.error.details, { model: 'gpt-fake-mini', efforts: ['low', 'medium'] })
  assert.deepEqual(fakeCall(codexBad.job.id).requests.map((request) => request.method), ['initialize', 'initialized', 'model/list', 'model/list'],
    'a refused effort opened no thread')
  const codexUnlisted = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=happy', model: 'gpt-fake-unlisted' })
  assert.deepEqual([codexUnlisted.job.status, codexUnlisted.job.catalog, codexUnlisted.job.servedModel], ['succeeded', 'absent', 'gpt-fake-unlisted'])
  for (const [model, effort, efforts] of [['claude-fake-mini', 'high', ['low', 'medium']], ['haiku', 'low', []]]) {
    const claudeBad = await start(codexHost, { prompt: 'FLOW_FAKE_MODE=happy', model, effort })
    assert.deepEqual([claudeBad.job.status, claudeBad.job.error?.kind, claudeBad.job.promptSent, claudeBad.job.catalog], ['failed', 'BAD_MODEL', false, null])
    assert.deepEqual(claudeBad.job.error.details, { model, efforts })
    assert.deepEqual(wrote(claudeBad.job.id).map((frame) => frame.request?.subtype ?? frame.type), ['initialize'], `${model}: the CLI was asked for more than its catalog`)
  }
  for (const [model, catalog, servedModel] of [['opus', 'listed', 'claude-fake-opus-2'], ['claude-fake-opus-2', 'listed', 'claude-fake-opus-2'], ['fable', 'absent', 'claude-fake-fable-3']]) {
    const served = await start(codexHost, { prompt: 'FLOW_FAKE_MODE=happy', model, effort: 'max' })
    assert.deepEqual([served.job.status, served.job.catalog, served.job.servedModel], ['succeeded', catalog, servedModel], `${model}: ${JSON.stringify(served.job.error)}`)
  }
  const substituted = await start(codexHost, { prompt: 'FLOW_FAKE_MODE=init-swap', model: 'opus' })
  assert.deepEqual([substituted.job.status, substituted.job.error?.kind, substituted.job.catalog], ['failed', 'MODEL_MISMATCH', 'listed'])
  assert.deepEqual(substituted.job.error.details, { expected: 'claude-fake-opus-2', served: 'claude-fake-1' })
  assert.ok(wrote(substituted.job.id).some((frame) => frame.request?.subtype === 'interrupt'), 'the substitute session was not interrupted')
  ok('the catalogs: a listed model at an unlisted effort, or with no efforts, fails BAD_MODEL before the thread or the prompt on both targets; an unlisted id succeeds with catalog absent; a Claude alias or its wire id is held to the resolved model, and a session that opens on another fails MODEL_MISMATCH')

  // Review mode pins SHAs before the job exists and forces read-only and the findings schema.
  const baseSha = git(repo, 'rev-parse', 'HEAD~1')
  const headSha = git(repo, 'rev-parse', 'HEAD')
  const review = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=happy', mode: 'adversarial-review', base: 'main~1', access: 'workspace-write' })
  assert.equal(review.job.status, 'succeeded')
  assert.deepEqual([review.job.baseSha, review.job.headSha, review.job.access], [baseSha, headSha, 'read-only'])
  const [reviewThread] = asked(review.job.id, 'thread/start')
  assert.equal(reviewThread.config.permissions[reviewThread.permissions].filesystem[repo], 'read')
  assert.deepEqual(asked(review.job.id, 'turn/start')[0].outputSchema, FINDINGS_SCHEMA)
  assert.ok(turnText(review.job.id).includes(`git diff ${baseSha} ${headSha}`))
  assert.equal(review.job.structured.findings.length, 1)
  const claudeReview = await start(codexHost, { prompt: 'FLOW_FAKE_MODE=happy', mode: 'adversarial-review', base: baseSha })
  assert.equal(claudeReview.job.structured.findings[0].file, 'a.txt')
  ok('adversarial review pins base and head to SHAs, forces read-only and the findings schema, and returns typed findings')

  // Every review route reads REVIEW_INSTRUCTION from schema.mjs. Both providers get it exactly
  // once, after the resolved refs and before the caller's focus.
  const times = (text, part) => text.split(part).length - 1
  const claudeBaseSha = claudeReview.job.baseSha
  for (const [text, base] of [[turnText(review.job.id), baseSha], [userTexts(claudeReview.job.id)[0], claudeBaseSha]]) {
    assert.equal(text, reviewPrompt(base, headSha, 'FLOW_FAKE_MODE=happy'))
    assert.equal(times(text, REVIEW_INSTRUCTION), 1)
    assert.ok(text.startsWith(`Review the diff \`git diff ${base} ${headSha}\``))
    assert.ok(text.endsWith('\n\nAdditional focus from the caller:\nFLOW_FAKE_MODE=happy'))
  }
  assert.equal(jobs.reviewPrompt, undefined, 'jobs.mjs keeps its own reviewPrompt')
  for (const clause of ['entry point', 'who sends', 'consequence', 'grounded-unresolved', 'missing', 'intended case', 'user-settled', 'new evidence', 'orchestrator call', 'premise']) {
    assert.ok(REVIEW_INSTRUCTION.includes(clause), `the reviewer instruction lost "${clause}"`)
  }
  for (const banned of ['report only findings you verified', 'a clean review has an empty findings array']) {
    assert.ok(!REVIEW_INSTRUCTION.toLowerCase().includes(banned), `the reviewer instruction says "${banned}"`)
  }
  // The native reader's copy sits between one ordered marker pair. The rule strips the newline
  // after the start marker and the one before the end marker, and nothing else.
  const [START, END] = ['<!-- flow-review-instruction:start -->', '<!-- flow-review-instruction:end -->']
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
  ok('the reviewer instruction lives in schema.mjs alone, reaches both providers once after the pinned refs, carries every required clause and neither banned phrase, and claude/agents/reader.md holds it byte for byte')

  const schema = { type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: { type: 'string' } } }
  for (const client of [claudeHost, codexHost]) {
    const typed = await start(client, { prompt: 'FLOW_FAKE_MODE=happy', outputSchema: schema })
    assert.deepEqual(typed.job.structured, { answer: '42' })
  }
  ok('a task outputSchema comes back parsed as structured on both targets')

  const strict = { type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: { type: 'integer' } } }
  for (const client of [claudeHost, codexHost]) {
    const mistyped = await start(client, { prompt: 'FLOW_FAKE_MODE=happy', outputSchema: strict })
    assert.deepEqual([mistyped.job.status, mistyped.job.error?.kind, mistyped.job.structured], ['failed', 'SCHEMA_OUTPUT', null])
    assert.deepEqual(mistyped.job.error.details.errors, ['$.answer: expected integer'])
    assert.equal(mistyped.job.output, '{"answer":"42"}', 'the raw answer is kept')
  }
  const badReview = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=bad-structure', mode: 'adversarial-review', base: 'main~1' })
  assert.deepEqual([badReview.job.status, badReview.job.error?.kind], ['failed', 'SCHEMA_OUTPUT'])
  assert.deepEqual(badReview.job.error.details.errors, ['$.findings[0]: missing the required property "basis"', '$.findings[0].severity: not one of the allowed values'])
  // basis names the reviewer's evidence: exactly three values, required, and systemic is gone.
  const sixFields = { severity: 'low', confidence: 90, title: 't', file: 'a.txt', line: 1, detail: 'd' }
  const findingErrors = (finding) => validate(FINDINGS_SCHEMA, { findings: [finding] })
  for (const basis of ['reproduced', 'code-path', 'grounded-unresolved']) assert.deepEqual(findingErrors({ ...sixFields, basis }), [], `basis ${basis} is refused`)
  assert.deepEqual(findingErrors(sixFields), ['$.findings[0]: missing the required property "basis"'])
  assert.deepEqual(findingErrors({ ...sixFields, basis: 'verified' }), ['$.findings[0].basis: not one of the allowed values'])
  assert.deepEqual(findingErrors({ ...sixFields, systemic: false }), ['$.findings[0]: missing the required property "basis"', '$.findings[0].systemic: not a property the schema allows'])
  assert.equal(FINDINGS_SCHEMA.properties.findings.items.required.length, 7)
  // A nested $id starts a resource its own references resolve in, and #name is an anchor, not a
  // pointer; the checker resolves every $ref as a pointer from the root, so it admits neither.
  const scoped = { type: 'object', $defs: { value: { type: 'string' }, child: { $id: 'https://example.invalid/child', type: 'object', $defs: { value: { type: 'integer' } }, properties: { value: { $ref: '#/$defs/value' } } } }, properties: { child: { $ref: '#/$defs/child' } } }
  for (const outputSchema of [{ type: 'object', patternProperties: {} }, { type: 'object', properties: { a: { type: 'text' } } }, { type: 'object', properties: { a: { $ref: '#/$defs/missing' } } },
    scoped, { type: 'object', properties: { a: { $ref: '#name' } } }, { type: 'object', properties: { a: { $ref: '#/%' } } }, { type: 'object', properties: { a: { type: 'string', pattern: 123 } } }, { type: 'object', required: ['x', 'x'], properties: { x: { type: 'string' } } }, { type: 'object', properties: { x: { type: ['string', 'string'] } } }]) {
    await refused(claudeHost, { outputSchema }, 'BAD_SCHEMA')
  }
  assert.equal(schemaProblem({ $id: 'https://example.invalid/root', type: 'object', $defs: { a: { type: 'string' } }, properties: { a: { $ref: '#/$defs/a' }, self: { $ref: '#' } } }), null, 'a root $id and pointers from the root are admitted')
  const multiple = ([of, value]) => validate({ type: 'object', properties: { n: { type: 'number', multipleOf: of } } }, { n: value }).length === 0
  assert.deepEqual([[1, 1e-10], [1, 1.0000000001], [0.1, 0.35], [3e-308, 1e308], [0.7, 1e300]].filter(multiple), [], 'a non-multiple fails, including one whose quotient overflows or rounds to an integer')
  assert.deepEqual([[1, 0], [1, -4], [0.1, 0.3], [0.01, 1.15], [1e-308, 1e308], [2.5, 1e21]].filter((pair) => !multiple(pair)), [], 'a multiple passes as the decimals JSON prints')
  ok('an answer that breaks its schema fails SCHEMA_OUTPUT on both targets and in review, a schema the server cannot check is refused, and multipleOf is exact')

  const slow = join(tmp, 'slow-pattern.json')
  writeFileSync(slow, JSON.stringify({ type: 'object', properties: { title: { type: 'string', pattern: '^([a-z]+\\s?)*$' } } }))
  const checkStarted = Date.now()
  assert.equal(checkAnswer(slow, { title: `${'a'.repeat(40)}!` }, 1000), null, 'a pattern that backtracks without end is killed, not waited on')
  assert.ok(Date.now() - checkStarted < 5000, `the kill took ${Date.now() - checkStarted} ms`)
  assert.deepEqual(checkAnswer(slow, { title: 'a b' }), [])
  assert.deepEqual(checkAnswer(slow, { title: 'A' }), ['$.title: does not match the pattern'])
  ok('the answer is checked in a child process that a timer kills, so a backtracking pattern cannot hold the runner')

  const expect = async (client, prompt, status, kind) => {
    const result = await start(client, { prompt })
    assert.equal(result.job.status, status, JSON.stringify(result.job.error))
    assert.equal(result.job.error?.kind ?? null, kind)
    return result
  }
  await expect(claudeHost, 'FLOW_FAKE_MODE=refusal', 'failed', 'REFUSAL')
  const claudeRefusal = await expect(codexHost, 'FLOW_FAKE_MODE=refusal', 'failed', 'REFUSAL')
  assert.equal(claudeRefusal.job.error.details.category, 'cyber')
  const began = Date.now()
  const swapped = await expect(codexHost, 'FLOW_FAKE_MODE=mismatch', 'failed', 'MODEL_MISMATCH')
  assert.deepEqual(swapped.job.error.details, { expected: 'claude-fake-1', served: 'claude-other-2' })
  assert.ok(Date.now() - began < 20_000, 'the swap stopped the turn instead of waiting out the budget')
  const swappedCall = fakeCall(swapped.job.id)
  assert.ok(await until(() => !alive(swappedCall.pid) && !alive(swappedCall.childPid)), 'the swapped provider group was killed')
  assert.ok(wrote(swapped.job.id).some((frame) => frame.request?.subtype === 'interrupt'), 'the swap was not interrupted')
  // A Codex turn the backend reroutes to another model fails on the model it moved to, and is
  // interrupted, even though the turn completes with an answer.
  const rerouted = await expect(claudeHost, 'FLOW_FAKE_MODE=reroute', 'failed', 'MODEL_MISMATCH')
  assert.deepEqual([rerouted.job.servedModel, rerouted.job.output, rerouted.job.error.details],
    ['gpt-fake-other', null, { expected: 'gpt-fake', served: 'gpt-fake-other', reason: 'highRiskCyberActivity' }])
  assert.deepEqual(journal(rerouted.job.id).find((event) => event.type === 'flow.stop'), { type: 'flow.stop', reason: 'MODEL_MISMATCH' })
  assert.deepEqual(asked(rerouted.job.id, 'turn/interrupt'), [{ threadId: THREAD, turnId: TURN }], 'the rerouted turn was not interrupted')
  const denied = await expect(codexHost, 'FLOW_FAKE_MODE=approval', 'failed', 'APPROVAL_REQUIRED')
  assert.equal(denied.job.output, 'fake answer', 'a denied turn keeps its answer')
  // Claude asks by control request only if something routes a prompt to flow. It is refused, and
  // the job ends APPROVAL_REQUIRED with the answer kept.
  const toolAsk = await expect(codexHost, 'FLOW_FAKE_MODE=can-use-tool', 'failed', 'APPROVAL_REQUIRED')
  assert.deepEqual([toolAsk.job.output, toolAsk.job.error.details], ['fake answer', { denied: ['Bash'] }])
  assert.deepEqual(wrote(toolAsk.job.id).filter((frame) => frame.type === 'control_response'),
    [{ type: 'control_response', response: { subtype: 'error', request_id: 'cli-1', error: 'Flow grants a delegated job no approvals.' } }])
  // Codex asks by server request. Each approval gets its method's decline, a request that is not an
  // approval gets -32601, and the job ends APPROVAL_REQUIRED with the answer kept.
  const declined = await expect(claudeHost, 'FLOW_FAKE_MODE=approval', 'failed', 'APPROVAL_REQUIRED')
  assert.deepEqual([declined.job.output, declined.job.error.details], ['fake answer', { method: 'item/commandExecution/requestApproval' }])
  const answers = Object.fromEntries(fakeCall(declined.job.id).responses.map((response) => [response.id, response.result ?? { code: response.error.code }]))
  const rejection = { decision: { denied: { rejection: 'Flow grants a delegated job no approvals.' } } }
  assert.deepEqual(answers, { 'srv-1': { decision: 'decline' }, 'srv-2': { decision: 'decline' }, 'srv-3': { permissions: {}, scope: 'turn' },
    'srv-4': rejection, 'srv-5': rejection, 'srv-6': { code: -32601 } })
  ok('refusals are typed on both targets, a model swap or a Codex reroute is latched and interrupted at once, a denied permission or a Claude tool request is APPROVAL_REQUIRED, and every approval request is declined in its own shape')

  const failing = await expect(claudeHost, 'FLOW_FAKE_MODE=exit-nonzero', 'failed', 'PROVIDER_ERROR')
  assert.ok(!failing.text.includes('SECRET-STDERR-TOKEN'), 'provider stderr reached the tool result')
  assert.ok(readFileSync(jobPath(failing.job.id, 'stderr.txt'), 'utf8').includes('SECRET-STDERR-TOKEN'))
  assert.equal((await expect(claudeHost, 'FLOW_FAKE_MODE=command-failure', 'succeeded', null)).job.commandFailures, 2)
  assert.equal((await expect(codexHost, 'FLOW_FAKE_MODE=command-failure', 'succeeded', null)).job.commandFailures, 1)
  const noisy = await expect(claudeHost, 'FLOW_FAKE_MODE=bad-json', 'succeeded', null)
  assert.ok(readFileSync(noisy.job.eventsPath, 'utf8').includes('this line is not json'))
  ok('stderr stays in stderr.txt, failed commands are counted, and a non-JSON line is journaled without breaking the fold')

  // Detach, then collect.
  const detached = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=slow', waitSeconds: 0 })
  assert.ok(['queued', 'running'].includes(detached.job.status))
  const collected = await claudeHost.call('delegation_result', { jobId: detached.job.id, waitSeconds: 30, events: 2 })
  assert.equal(collected.job.status, 'succeeded')
  assert.equal(collected.job.events.length, 2)
  assert.equal(JSON.parse(collected.job.events.at(-1)).method, 'turn/completed')
  ok('waitSeconds 0 detaches, and delegation_result waits for the outcome and returns the trailing events')

  // Continue resumes the provider thread, same cwd and access.
  const resumed = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=happy again', continue: codexRead.job.id })
  assert.equal(resumed.job.threadId, codexRead.job.threadId)
  assert.equal(resumed.job.parentJobId, codexRead.job.id)
  const [resumeThread] = asked(resumed.job.id, 'thread/resume')
  assert.equal(resumeThread.threadId, codexRead.job.threadId)
  assert.match(resumeThread.permissions, PROFILE_NAME)
  assert.equal(resumeThread.config.permissions[resumeThread.permissions].filesystem[repo], 'read')
  assert.deepEqual(asked(resumed.job.id, 'thread/start'), [], 'a continuation opens no new thread')
  const claudeResumed = await start(codexHost, { prompt: 'FLOW_FAKE_MODE=happy again', continue: claudeRead.job.id })
  const claudeArgv = fakeCall(claudeResumed.job.id).argv
  assert.equal(claudeArgv[claudeArgv.indexOf('--resume') + 1], claudeRead.job.threadId)
  assert.ok(!claudeArgv.includes('--session-id'))
  assert.equal(claudeResumed.job.threadId, claudeRead.job.threadId)
  await refused(claudeHost, { continue: codexRead.job.id, access: 'workspace-write' }, 'BAD_REQUEST')
  ok('continue resumes the same Codex thread and Claude session, and refuses a changed access')

  // continue takes a finished job only. A running one is refused, with a pointer to
  // delegation_steer, and left running.
  for (const client of [claudeHost, codexHost]) {
    const running = await start(client, { prompt: 'FLOW_FAKE_MODE=hang', waitSeconds: 0 })
    assert.ok(await until(() => readJob(running.job.id).threadId), 'the running job recorded its provider thread')
    const continued = await start(client, { prompt: 'FLOW_FAKE_MODE=happy new direction', continue: running.job.id })
    assert.deepEqual([continued.ok, continued.error?.kind], [false, 'JOB_STATE'], JSON.stringify(continued))
    assert.match(continued.error.message, /delegation_steer/)
    assert.equal(readJob(running.job.id).status, 'running', 'a refused continuation stopped the job')
    assert.equal((await client.call('delegation_cancel', { jobId: running.job.id })).job.status, 'cancelled')
  }
  ok('continuing a running job on either target is refused with JOB_STATE and leaves the job running')

  // Cancel stops the whole provider group.
  const hanging = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=hang', waitSeconds: 0, access: 'workspace-write' })
  const hangCall = await until(() => fakeCall(hanging.job.id)?.childPid && fakeCall(hanging.job.id))
  await refused(claudeHost, { access: 'workspace-write' }, 'WORKSPACE_BUSY')
  assert.equal((await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=happy' })).job.status, 'succeeded', 'a reader shares a busy worktree')
  const cancelled = await claudeHost.call('delegation_cancel', { jobId: hanging.job.id })
  assert.equal(cancelled.job.status, 'cancelled')
  assert.equal(cancelled.job.error.kind, 'CANCELLED')
  assert.ok(await until(() => !alive(hangCall.pid) && !alive(hangCall.childPid)), 'cancel left part of the provider group running')
  assert.equal(existsSync(hangCall.env.TMPDIR), false, 'the cancelled job kept its TMPDIR')
  // The App Server took turn/interrupt while it was still alive to record it, and the runner
  // journaled its answer before signalling the group.
  assert.deepEqual(asked(hanging.job.id, 'turn/interrupt'), [{ threadId: THREAD, turnId: TURN }])
  const stops = journal(hanging.job.id).filter((event) => typeof event.type === 'string' && event.type.startsWith('flow.'))
  assert.deepEqual(stops, [{ type: 'flow.stop', reason: 'CANCELLED' }, { type: 'flow.interrupt', method: 'turn/interrupt', delivered: true }])
  assert.equal((await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=happy', access: 'workspace-write' })).job.status, 'succeeded', 'cancel released the lease')
  const claudeHanging = await start(codexHost, { prompt: 'FLOW_FAKE_MODE=hang', waitSeconds: 0 })
  const claudeHangCall = await until(() => fakeCall(claudeHanging.job.id)?.childPid && fakeCall(claudeHanging.job.id))
  assert.equal((await codexHost.call('delegation_cancel', { jobId: claudeHanging.job.id })).job.status, 'cancelled')
  assert.ok(await until(() => !alive(claudeHangCall.pid) && !alive(claudeHangCall.childPid)), 'cancel left part of the Claude group running')
  assert.ok(wrote(claudeHanging.job.id).some((frame) => frame.request?.subtype === 'interrupt'), 'the Claude CLI got no interrupt')
  const claudeStops = journal(claudeHanging.job.id).filter((event) => typeof event.type === 'string' && event.type.startsWith('flow.'))
  assert.deepEqual(claudeStops, [{ type: 'flow.stop', reason: 'CANCELLED' }, { type: 'flow.interrupt', method: 'interrupt', delivered: true }])
  ok('one writer per worktree, readers alongside it, and cancel interrupts the Codex turn or the Claude session, then kills the provider and its children, removes its TMPDIR and frees the lease')

  // The Codex session steers its open turn against that turn's own id, and a turn that has ended
  // takes no steer. The session is driven directly here, over the fake App Server.
  const steerId = randomUUID()
  const steerDir = jobs.jobDir(steerId)
  mkdirSync(join(steerDir, 'tmp'), { recursive: true })
  writeFileSync(join(steerDir, 'prompt.txt'), 'FLOW_FAKE_MODE=hang')
  let steerChild = null
  const session = await codexTransport.open({
    job: { id: steerId, target: 'codex', cwd: repo, worktree: repo, access: 'read-only', model: 'gpt-fake', effort: 'low', hasSchema: false, resumeThreadId: null },
    dir: steerDir, bin: join(fakeBin, 'codex'), seat: SEAT, env: { ...ENV, TMPDIR: join(steerDir, 'tmp'), FLOW_DELEGATION_DEPTH: '1', FLOW_DELEGATION_JOB: steerId },
    onSpawn: (child) => { steerChild = child }, onLine: () => {},
  })
  assert.deepEqual(await session.steer('before the prompt'), { delivered: false, error: 'the turn has ended' })
  await session.send('FLOW_FAKE_MODE=hang')
  assert.equal(session.turnOpen, true)
  assert.deepEqual(await session.steer('also count the lines'), { delivered: true })
  assert.deepEqual(asked(steerId, 'turn/steer'), [{ threadId: THREAD, expectedTurnId: TURN, input: [{ type: 'text', text: 'also count the lines', text_elements: [] }] }])
  assert.deepEqual(await session.interrupt(), { method: 'turn/interrupt', delivered: true })
  assert.ok(await until(() => session.turnEnded), 'the interrupted turn never ended')
  assert.deepEqual(await session.steer('too late'), { delivered: false, error: 'the turn has ended' })
  assert.equal(await session.interrupt(), null, 'an ended turn takes no interrupt')
  session.close()
  try { process.kill(-steerChild.pid, 'SIGKILL') } catch {}
  ok('the Codex session steers its open turn with turn/steer against the turn id, interrupts it, and takes neither once the turn has ended')

  // delegation_steer puts an instruction into the running turn of the same job. Codex takes it as
  // turn/steer against the open turn's id. Claude takes it as a priority 'next' user message and
  // acknowledges it by replaying its uuid: folded into the running turn (steer), replayed on receipt
  // and run as the next turn (steer-drain), or replayed only when it runs as the next turn
  // (steer-next). The answer carries the steer, and the job keeps its id.
  const steerOn = async (client, mode) => {
    const running = await start(client, { prompt: `FLOW_FAKE_MODE=${mode} count the files`, waitSeconds: 0 })
    assert.ok(await until(() => readJob(running.job.id).turnOpen), `${mode}: the turn never opened`)
    const steered = await client.call('delegation_steer', { jobId: running.job.id, prompt: 'also give the total' })
    assert.deepEqual([steered.ok, steered.steer.status, steered.job.id], [true, 'delivered', running.job.id], JSON.stringify(steered))
    assert.match(steered.summary, /^steer delivered \| /)
    const done = await client.call('delegation_result', { jobId: running.job.id, waitSeconds: 30 })
    assert.deepEqual([done.job.status, done.job.output], ['succeeded', 'fake answer; steered: also give the total'], JSON.stringify(done.job))
    assert.deepEqual(done.job.steers.map(({ id, status, error }) => ({ id, status, error })), [{ id: steered.steer.id, status: 'delivered', error: null }])
    assert.deepEqual(journal(running.job.id).filter((event) => event.type === 'flow.steer'), [{ type: 'flow.steer', id: steered.steer.id, delivered: true, error: null }])
    return running.job.id
  }
  const codexSteered = await steerOn(claudeHost, 'steer')
  assert.deepEqual(asked(codexSteered, 'turn/steer'), [{ threadId: THREAD, expectedTurnId: TURN, input: [{ type: 'text', text: 'also give the total', text_elements: [] }] }])
  for (const [mode, results] of [['steer', 1], ['steer-drain', 2], ['steer-next', 2]]) {
    const id = await steerOn(codexHost, mode)
    const users = wrote(id).filter((frame) => frame.type === 'user')
    assert.deepEqual(users.map((frame) => [frame.message.content[0].text, frame.priority ?? null, frame.client_composed, frame.session_id]),
      [[`FLOW_FAKE_MODE=${mode} count the files`, null, true, readJob(id).threadId], ['also give the total', 'next', true, readJob(id).threadId]])
    assert.notEqual(users[0].uuid, users[1].uuid)
    assert.equal(journal(id).filter((event) => event.type === 'result').length, results, `${mode}: the steer ran in the wrong turn`)
  }
  // A permission the first turn was denied fails the job even when a steer then runs as a second
  // turn that is denied nothing, and the answer is the second turn's.
  const deniedFirst = await start(codexHost, { prompt: 'FLOW_FAKE_MODE=steer-denied count the files', waitSeconds: 0 })
  assert.ok(await until(() => readJob(deniedFirst.job.id).turnOpen), 'steer-denied: the turn never opened')
  assert.equal((await codexHost.call('delegation_steer', { jobId: deniedFirst.job.id, prompt: 'also give the total' })).steer.status, 'delivered')
  const deniedDone = await codexHost.call('delegation_result', { jobId: deniedFirst.job.id, waitSeconds: 30 })
  assert.deepEqual([deniedDone.job.status, deniedDone.job.error?.kind, deniedDone.job.output, deniedDone.job.error?.details],
    ['failed', 'APPROVAL_REQUIRED', 'fake answer; steered: also give the total', { denied: ['Read'] }], JSON.stringify(deniedDone.job))
  assert.equal(journal(deniedFirst.job.id).filter((event) => event.type === 'result').length, 2)
  ok('a steer reaches the running turn of the same job on both targets: Codex through turn/steer against the open turn, Claude as a priority next message acknowledged by its replay, folded in or run as the next turn, with stdin closed only after a result that follows the replay, the last result as the answer, and a permission denied in any turn failing the job')

  // A steer is refused, and nothing is written, for a malformed call, a job not visible here, a
  // queued job, a job whose turn has not opened, and a finished job.
  const steerRefused = async (client, args, kind) => {
    const result = await client.call('delegation_steer', args)
    assert.deepEqual([result.ok, result.error?.kind], [false, kind], JSON.stringify(result))
    if (args.jobId) assert.equal(existsSync(jobPath(args.jobId, 'steer')), false, `${kind}: a refused steer wrote a file`)
  }
  await steerRefused(claudeHost, { jobId: codexRead.job.id, prompt: ' ' }, 'BAD_REQUEST')
  await steerRefused(claudeHost, { jobId: codexRead.job.id, prompt: 'x'.repeat(65_537) }, 'BAD_REQUEST')
  await steerRefused(claudeHost, { jobId: codexRead.job.id, prompt: 'x', waitSeconds: 1 }, 'BAD_REQUEST')
  await steerRefused(claudeHost, { jobId: claudeRead.job.id, prompt: 'x' }, 'JOB_NOT_FOUND')
  const queued = { ...readJob(codexRead.job.id), id: randomUUID(), status: 'queued', createdAt: new Date().toISOString(), endedAt: null, turnOpen: false }
  mkdirSync(jobs.jobDir(queued.id), { recursive: true })
  jobs.writeJob(queued)
  await steerRefused(claudeHost, { jobId: queued.id, prompt: 'x' }, 'JOB_STATE')
  jobs.settle(queued, 'cancelled')
  const unopened = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=slow', waitSeconds: 0 })
  assert.ok(await until(() => readJob(unopened.job.id).status === 'running'))
  await steerRefused(claudeHost, { jobId: unopened.job.id, prompt: 'x' }, 'JOB_STATE')
  assert.equal((await claudeHost.call('delegation_result', { jobId: unopened.job.id, waitSeconds: 30 })).job.status, 'succeeded', 'a refused steer stopped the job')
  await steerRefused(claudeHost, { jobId: codexRead.job.id, prompt: 'x' }, 'JOB_STATE')
  await steerRefused(codexHost, { jobId: claudeRead.job.id, prompt: 'x' }, 'JOB_STATE')
  ok('a steer with an empty or oversized prompt, an unknown argument, an invisible job, a queued job, a job with no open turn or a finished job is refused, and nothing is written')

  // A provider that refuses the steer makes it failed, with its message, and the job runs on.
  const refusing = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=steer-refused', waitSeconds: 0 })
  assert.ok(await until(() => readJob(refusing.job.id).turnOpen))
  const refusedSteer = await claudeHost.call('delegation_steer', { jobId: refusing.job.id, prompt: 'change course' })
  assert.deepEqual([refusedSteer.ok, refusedSteer.steer.status, refusedSteer.job.status], [false, 'failed', 'running'], JSON.stringify(refusedSteer))
  assert.match(refusedSteer.steer.error, /this turn cannot be steered right now/)
  assert.equal((await claudeHost.call('delegation_cancel', { jobId: refusing.job.id })).job.status, 'cancelled')
  // A steer the server wrote just before the Codex turn completed finds no open turn in the runner:
  // it is answered failed, and turn/steer is never sent. The server itself refuses it from then on.
  const lingering = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=linger', waitSeconds: 0 })
  assert.ok(await until(() => existsSync(jobPath(lingering.job.id, 'events.jsonl')) && journal(lingering.job.id).some((event) => event.method === 'turn/completed')
    && readJob(lingering.job.id).status === 'running' && !readJob(lingering.job.id).turnOpen), 'the lingering job never showed a completed turn while its runner ran')
  await steerRefused(claudeHost, { jobId: lingering.job.id, prompt: 'too late' }, 'JOB_STATE')
  const lateSteer = randomUUID()
  mkdirSync(jobPath(lingering.job.id, 'steer'))
  writeFileSync(jobPath(lingering.job.id, 'steer', '.late'), JSON.stringify({ id: lateSteer, prompt: 'too late', at: new Date().toISOString() }))
  renameSync(jobPath(lingering.job.id, 'steer', '.late'), jobPath(lingering.job.id, 'steer', `${lateSteer}.json`))
  const lateAck = await until(() => { try { return JSON.parse(readFileSync(jobPath(lingering.job.id, 'steer', `${lateSteer}.ack.json`), 'utf8')) } catch { return null } })
  assert.deepEqual(lateAck, { id: lateSteer, delivered: false, error: 'the turn has ended' })
  const lingered = await claudeHost.call('delegation_result', { jobId: lingering.job.id, waitSeconds: 30 })
  assert.equal(lingered.job.status, 'succeeded')
  assert.deepEqual(lingered.job.steers.map(({ id, status, error }) => [id, status, error]), [[lateSteer, 'failed', 'the turn has ended']])
  assert.deepEqual(asked(lingering.job.id, 'turn/steer'), [], 'a steer reached a turn that had completed')
  // A runner that never answers leaves the steer unknown, never delivered.
  const frozen = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=hang', waitSeconds: 0 })
  const frozenCall = await until(() => fakeCall(frozen.job.id)?.childPid && fakeCall(frozen.job.id))
  assert.ok(await until(() => readJob(frozen.job.id).turnOpen))
  const frozenRunner = readJob(frozen.job.id).runnerPid
  process.kill(frozenRunner, 'SIGSTOP')
  const pendingSteer = claudeHost.call('delegation_steer', { jobId: frozen.job.id, prompt: 'anyone there' })
  await sleep(1000)
  process.kill(frozenRunner, 'SIGKILL')
  const lostSteer = await pendingSteer
  assert.deepEqual([lostSteer.ok, lostSteer.steer.status, lostSteer.job.status, lostSteer.job.error?.kind], [false, 'unknown', 'unknown', 'RUNNER_LOST'], JSON.stringify(lostSteer))
  assert.ok(await until(() => !alive(frozenCall.pid) && !alive(frozenCall.childPid)), 'the frozen runner left its provider group running')
  ok('a steer the provider refuses is failed with its message and the job runs on, a steer that finds the Codex turn completed is failed without turn/steer, and a steer no runner answers is unknown')

  // A runner that dies leaves an unknown outcome, and its lease does not outlive it.
  const orphan = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=hang', waitSeconds: 0, access: 'workspace-write' })
  const orphanCall = await until(() => fakeCall(orphan.job.id)?.childPid && fakeCall(orphan.job.id))
  process.kill(readJob(orphan.job.id).runnerPid, 'SIGKILL')
  await until(() => !alive(readJob(orphan.job.id).runnerPid))
  const lost = await claudeHost.call('delegation_result', { jobId: orphan.job.id })
  assert.equal(lost.job.status, 'unknown')
  assert.equal(lost.job.error.kind, 'RUNNER_LOST')
  assert.ok(await until(() => !alive(orphanCall.pid) && !alive(orphanCall.childPid)), 'the orphaned provider group was killed')
  assert.equal(existsSync(orphanCall.env.TMPDIR), false, 'a dead runner\'s TMPDIR outlived the settled job')
  await refused(claudeHost, { continue: orphan.job.id }, 'JOB_STATE')
  assert.equal((await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=happy', access: 'workspace-write' })).job.status, 'succeeded', 'a dead writer kept its lease')
  ok('a dead runner reads unknown with RUNNER_LOST, its TMPDIR is removed, it cannot be continued, and its lease is reclaimed')

  // A job settled long after its runner died records a group id that now names someone else's
  // group: a process with that pid and a different start. Nothing may be signalled.
  const bystander = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' })
  const deadPid = spawnSync('true').pid
  const reused = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=happy' })
  jobs.writeJob({ ...readJob(reused.job.id), status: 'running', endedAt: null, runnerPid: deadPid, runnerStart: '1', providerPgid: bystander.pid, providerStart: '1' })
  const recycled = await claudeHost.call('delegation_result', { jobId: reused.job.id })
  assert.equal(recycled.job.status, 'unknown')
  await sleep(300)
  assert.ok(alive(bystander.pid), 'a reused group id was signalled')
  process.kill(-bystander.pid, 'SIGKILL')
  ok('a recorded provider group whose id now names another process is never signalled')

  // A write lease outlives its job while the job's provider group holds a member that can still
  // write, which a zombie cannot. A process this smoke spawned stays a zombie until the event loop
  // reaps it, so a group killed in synchronous code holds only a zombie: kill(-pgid, 0) still
  // answers for it, and the group reads gone all the same.
  const groupOf = (child) => ({ providerPgid: child.pid, providerStart: jobs.startToken(child.pid, { zombie: true }) })
  const leaseHolder = (status, group) => {
    const held = { ...readJob(reused.job.id), id: randomUUID(), access: 'workspace-write', worktree: join(tmp, `held-${randomUUID()}`),
      status, endedAt: null, runnerPid: deadPid, runnerStart: '1', tmpDir: null, ...group }
    mkdirSync(jobs.jobDir(held.id), { recursive: true })
    jobs.writeJob(held)
    jobs.acquireLease(held)
    return held
  }
  const writer = (worktree) => {
    const job = { id: randomUUID(), access: 'workspace-write', worktree, status: 'queued', createdAt: new Date().toISOString() }
    mkdirSync(jobs.jobDir(job.id), { recursive: true })
    jobs.writeJob(job)
    return job
  }
  const busy = (worktree) => assert.throws(() => jobs.acquireLease(writer(worktree)), (error) => error.kind === 'WORKSPACE_BUSY')
  const leaseOf = (worktree) => { try { return readdirSync(join(state, 'leases', createHash('sha256').update(worktree).digest('hex'))) } catch { return [] } }
  const reaped = (child) => new Promise((resolve) => child.once('exit', resolve))

  // Waits without yielding to the event loop, so the smoke never reaps the process meanwhile.
  const becameZombie = (pid) => {
    for (const end = Date.now() + 5_000; Date.now() < end; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)) {
      try { const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'); if (stat.slice(stat.lastIndexOf(')') + 2)[0] === 'Z') return true } catch { return false }
    }
    return false
  }

  const survivor = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' })
  const ended = leaseHolder('succeeded', groupOf(survivor))
  busy(ended.worktree)
  const survivorGone = reaped(survivor)
  process.kill(-survivor.pid, 'SIGKILL')
  assert.ok(becameZombie(survivor.pid), 'the killed member never showed as an unreaped zombie')
  let killAnswers = true
  try { process.kill(-survivor.pid, 0) } catch { killAnswers = false }
  assert.ok(killAnswers, 'kill(-pgid, 0) no longer answers for a group of zombies, so this case shows nothing')
  assert.equal(jobs.providerGroupAlive(readJob(ended.id)), false, 'a group holding only a zombie read as alive')
  // The same zombie-only group, seen through a /proc reader that shows what this smoke cannot build
  // portably. Each view leaves a member that may still write, or no proof there is none.
  const realProc = { list: (path) => readdirSync(path), read: (path) => readFileSync(path, 'utf8') }
  const groupId = survivor.pid
  const thread = String(groupId + 1_000_000)
  const unreadable = String(groupId + 2_000_000)
  const views = {
    // A leader whose stat reads Z while another of its threads runs: main called pthread_exit.
    'a zombie leader with a running thread': {
      list: (path) => (path === `/proc/${groupId}/task` ? [...realProc.list(path), thread] : realProc.list(path)),
      read: (path) => (path === `/proc/${groupId}/task/${thread}/stat` ? `${thread} (worker) R 1 ${groupId} ${groupId} 0` : realProc.read(path)),
    },
    // kill(-pgid, 0) answers, and the scan finds no member: hidepid hides it.
    'a scan that finds no member while kill answers': { list: (path) => (path === '/proc' ? [] : realProc.list(path)), read: realProc.read },
    // An entry the scan cannot read.
    'a member whose stat cannot be read': {
      list: realProc.list,
      read: (path) => { if (path === `/proc/${groupId}/stat`) throw Object.assign(new Error('denied'), { code: 'EACCES' }); return realProc.read(path) },
    },
    // The readable zombie beside an entry the scan cannot read, so the scan still finds a member
    // and only the unreadable entry can keep the group alive.
    'a zombie member beside an unreadable one': {
      list: (path) => (path === '/proc' ? [...realProc.list(path), unreadable] : realProc.list(path)),
      read: (path) => { if (path === `/proc/${unreadable}/stat`) throw Object.assign(new Error('denied'), { code: 'EACCES' }); return realProc.read(path) },
    },
  }
  for (const [view, proc] of Object.entries(views)) assert.equal(jobs.providerGroupAlive(readJob(ended.id), proc), true, `${view} read as gone`)
  const zombieTaker = writer(ended.worktree)
  jobs.acquireLease(zombieTaker)
  assert.deepEqual(leaseOf(ended.worktree), [zombieTaker.id])
  await survivorGone

  // reconcile's SIGKILL is only queued when it returns, so the lease goes then or at the next
  // takeover, once nothing but a zombie is left.
  const straggler = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' })
  const stragglerGone = reaped(straggler)
  const orphaned = leaseHolder('running', groupOf(straggler))
  assert.equal(jobs.reconcile(readJob(orphaned.id)).status, 'unknown')
  const next = writer(orphaned.worktree)
  const took = await until(() => {
    try { jobs.acquireLease(next); return true } catch (error) { if (error.kind !== 'WORKSPACE_BUSY') throw error; return false }
  }, 5_000)
  assert.ok(took && leaseOf(orphaned.worktree).join() === next.id, 'the lease of a reconciled writer was never taken over')
  await stragglerGone
  ok('a write lease is released or taken over only once every thread of its provider group is a zombie, never while one may run or the view is incomplete')

  // The record is what a takeover judges the lease by, so the 14-day prune never removes the
  // record of a job its lease still names, however long ago the job ended.
  const prunedGroup = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' })
  const prunedGroupGone = reaped(prunedGroup)
  const oldWriter = leaseHolder('succeeded', groupOf(prunedGroup))
  jobs.writeJob({ ...readJob(oldWriter.id), endedAt: new Date(Date.now() - 15 * 86_400_000).toISOString() })
  jobs.prune()
  assert.ok(existsSync(jobPath(oldWriter.id, 'job.json')), 'the prune removed the record of a job whose lease is still held')
  busy(oldWriter.worktree)
  process.kill(-prunedGroup.pid, 'SIGKILL')
  await prunedGroupGone
  jobs.acquireLease(writer(oldWriter.worktree))
  jobs.prune()
  assert.equal(existsSync(jobs.jobDir(oldWriter.id)), false, 'the prune kept an old record whose lease was taken over')
  ok('the prune keeps the record of an ended job while its lease is held, and removes it once the lease has moved on')

  // A T3 writer seat holds a worktree's lease directory through a file named for its seat id. While
  // its seat has no closed stamp, its record not yet written included while the holder is under a
  // minute old, every write job there is refused; once closed, the leftover holder is dropped and
  // the job takes the lease.
  const seatHeld = join(tmp, `seat-held-${randomUUID()}`)
  const holder = seatStore.newId()
  mkdirSync(jobs.leaseDirOf(seatHeld), { recursive: true })
  writeFileSync(join(jobs.leaseDirOf(seatHeld), holder), '')
  const seatBusy = () => assert.throws(() => jobs.acquireLease(writer(seatHeld)), (error) => error.kind === 'WORKSPACE_BUSY' &&
    error.message === `T3 seat ${holder} holds this worktree until it is closed with seat.mjs close.` && error.details?.seatId === holder)
  seatBusy()
  seatStore.writeRecord({ v: 1, id: holder, access: 'workspace-write', worktree: seatHeld }, null)
  seatBusy()
  assert.deepEqual(leaseOf(seatHeld), [holder], 'a refused write job touched the seat holder')
  seatStore.stamp(holder, 'closed', { verdict: 'valid', reasons: [] })
  const afterSeat = writer(seatHeld)
  jobs.acquireLease(afterSeat)
  assert.deepEqual(leaseOf(seatHeld), [afterSeat.id])
  jobs.releaseLease(afterSeat)
  // A stale job file beside an unclosed seat holder: the job file goes, and the seat still holds.
  const both = join(tmp, `seat-and-job-${randomUUID()}`)
  const staleJob = writer(both)
  jobs.acquireLease(staleJob)
  jobs.writeJob({ ...readJob(staleJob.id), status: 'succeeded', endedAt: new Date().toISOString() })
  const second = seatStore.newId()
  writeFileSync(join(jobs.leaseDirOf(both), second), '')
  assert.throws(() => jobs.acquireLease(writer(both)), (error) => error.details?.seatId === second)
  assert.deepEqual(leaseOf(both), [second])
  ok('an unclosed T3 seat holder in a worktree\'s lease directory refuses a write job WORKSPACE_BUSY naming the seat, beside a stale job file too, and a closed one is dropped so the job takes the lease')

  // A record names its job's TMPDIR, and reconcile removes that path only when it is one tmpPath
  // could have given the job: a direct child of /tmp, the job's prefix and 8 hex characters, and a
  // directory rather than a symlink. A record rewritten to name anything else still settles, and
  // what it named survives: a tree outside /tmp, one in /tmp under another name, and a symlink in
  // /tmp under the right name, pointing out.
  const outside = join(tmp, 'outside')
  for (const [what, aim, link] of [
    ['a tree outside /tmp', (prefix) => join(outside, 'backups', `${prefix}0123abcd`), false],
    ['a tree in /tmp under another name', (prefix) => join(TMP_ROOT, `${prefix}archive`), false],
    ['a symlink in /tmp under the right name', (prefix) => join(TMP_ROOT, `${prefix}0123abcd`), true]]) {
    const id = randomUUID()
    const tmpDir = aim(`flow-${id.slice(0, 8)}-`)
    const tree = link ? join(outside, `linked-${id}`) : tmpDir
    if (dirname(tmpDir) === TMP_ROOT) strays.push(tmpDir)
    mkdirSync(tree, { recursive: true })
    writeFileSync(join(tree, 'keep'), '')
    if (link) symlinkSync(tree, tmpDir)
    mkdirSync(jobs.jobDir(id), { recursive: true })
    jobs.writeJob({ ...readJob(reused.job.id), id, status: 'running', endedAt: null, runnerPid: deadPid, runnerStart: '1', providerPgid: null, providerStart: null, tmpDir })
    const aimedAt = await claudeHost.call('delegation_result', { jobId: id })
    assert.deepEqual([aimedAt.job.status, aimedAt.job.error?.kind], ['unknown', 'RUNNER_LOST'], `${what}: ${JSON.stringify(aimedAt.job)}`)
    assert.ok(lstatSync(tmpDir, { throwIfNoEntry: false }) && existsSync(join(tree, 'keep')), `${what}: settling the job removed what its record named`)
  }
  ok('a dead runner\'s record that names anything but a TMPDIR of its own job settles without removing it')

  // A directory nobody may enter, left in TMPDIR, is one a plain recursive removal cannot empty.
  // The job still settles, its TMPDIR goes and its lease is freed, whether its runner ends it or
  // reconcile settles it after the runner died.
  for (const [client, target] of [[claudeHost, 'codex'], [codexHost, 'claude']]) {
    const locked = await start(client, { prompt: 'FLOW_FAKE_MODE=locked-tmp', access: 'workspace-write' })
    assert.equal(locked.job?.status, 'succeeded', `${target}: ${JSON.stringify(locked)}`)
    assert.equal(existsSync(fakeCall(locked.job.id).env.TMPDIR), false, `${target}: a TMPDIR holding a locked directory outlived the job`)
  }
  const wedged = { ...readJob(reused.job.id), id: randomUUID(), access: 'workspace-write', status: 'running', endedAt: null,
    runnerPid: deadPid, runnerStart: '1', providerPgid: null, providerStart: null }
  wedged.tmpDir = jobs.tmpPath(wedged.id)
  mkdirSync(jobs.jobDir(wedged.id), { recursive: true })
  jobs.writeJob(wedged)
  jobs.acquireLease(wedged)
  jobs.makeTmp(wedged.tmpDir)
  mkdirSync(join(wedged.tmpDir, 'locked', 'inner'), { recursive: true })
  writeFileSync(join(wedged.tmpDir, 'locked', 'inner', 'file'), '')
  chmodSync(join(wedged.tmpDir, 'locked'), 0)
  const unwedged = await claudeHost.call('delegation_result', { jobId: wedged.id })
  assert.deepEqual([unwedged.job?.status, unwedged.job?.error?.kind], ['unknown', 'RUNNER_LOST'], JSON.stringify(unwedged))
  assert.equal(existsSync(wedged.tmpDir), false, 'a dead runner\'s TMPDIR holding a locked directory outlived the settled job')
  assert.equal((await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=happy', access: 'workspace-write' })).job.status, 'succeeded', 'a dead writer whose TMPDIR resisted removal kept its lease')
  ok('a TMPDIR holding a directory nobody may enter is still removed, and the job settles and frees its lease, from the runner and from reconcile')

  // A process the job left outside its provider's group can still write TMPDIR while dropTmp
  // empties it. Here a directory in TMPDIR, holding one nobody may enter, is renamed aside and
  // replaced by a symlink to a tree outside TMPDIR right after the first node:fs call that names
  // it, whichever call that is, so a removal that checks a path and then uses it cannot pass. The
  // tree the symlink names keeps its modes and its file, and the directory the removal checked is
  // the one it emptied.
  const target = join(tmp, 'substituted')
  mkdirSync(join(target, 'sealed'), { recursive: true })
  writeFileSync(join(target, 'sealed', 'keep'), '')
  chmodSync(join(target, 'sealed'), 0o500)
  chmodSync(target, 0o750)
  const raced = randomUUID()
  const racedTmp = jobs.tmpPath(raced)
  strays.push(racedTmp)
  jobs.makeTmp(racedTmp)
  mkdirSync(join(racedTmp, 'swapped', 'locked'), { recursive: true })
  chmodSync(join(racedTmp, 'swapped', 'locked'), 0)
  const originals = {}
  let swappedAfter = null
  for (const name of Object.keys(fs).filter((key) => key.endsWith('Sync') && typeof fs[key] === 'function')) {
    const original = originals[name] = fs[name]
    fs[name] = function (path, ...rest) {
      const result = original.call(this, path, ...rest)
      if (!swappedAfter && typeof path === 'string' && basename(path) === 'swapped') {
        swappedAfter = name
        originals.renameSync(join(racedTmp, 'swapped'), join(racedTmp, 'swapped.real'))
        originals.symlinkSync(target, join(racedTmp, 'swapped'))
      }
      return result
    }
  }
  syncBuiltinESMExports()
  try { jobs.dropTmp(raced, racedTmp) } finally { Object.assign(fs, originals); syncBuiltinESMExports() }
  const modes = [target, join(target, 'sealed')].map((path) => lstatSync(path).mode & 0o777)
  const kept = existsSync(join(target, 'sealed', 'keep'))
  const lockedLeft = existsSync(join(racedTmp, 'swapped.real', 'locked'))
  // Put back what the smoke's cleanup needs before any assertion can end the run.
  chmodSync(join(target, 'sealed'), 0o700)
  if (lockedLeft) chmodSync(join(racedTmp, 'swapped.real', 'locked'), 0o700)
  assert.ok(swappedAfter, 'dropTmp never named the directory the case replaces')
  assert.deepEqual(modes, [0o750, 0o500], `dropTmp changed the modes of a tree a symlink swapped in after ${swappedAfter} named, to ${modes.map((mode) => mode.toString(8))}`)
  assert.ok(kept, 'dropTmp removed a file from a tree a symlink swapped in')
  assert.equal(lockedLeft, false, 'dropTmp left the directory it checked, and acted on what replaced it')
  ok('a directory in TMPDIR swapped for a symlink after dropTmp first names it leaves the tree the symlink names untouched')

  // Of many admissions racing to take over one stale lease, exactly one holds it afterwards.
  const RACER = String.raw`
    import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
    import { randomUUID } from 'node:crypto'
    const { acquireLease, jobDir, writeJob } = await import(process.env.JOBS_URL)
    const [worktree, go, ready] = process.argv.slice(1)
    const job = { id: randomUUID(), access: 'workspace-write', worktree, status: 'queued', createdAt: new Date().toISOString() }
    mkdirSync(jobDir(job.id), { recursive: true })
    writeJob(job)
    writeFileSync(ready + job.id, '')
    while (!existsSync(go)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1)
    try { acquireLease(job); console.log('won ' + job.id) } catch (error) { console.log('lost ' + (error.kind ?? error.message)) }`
  for (let round = 0; round < 8; round++) {
    const worktree = join(tmp, `race-${round}`)
    const stale = { id: randomUUID(), access: 'workspace-write', worktree, status: 'failed', createdAt: new Date().toISOString() }
    mkdirSync(jobs.jobDir(stale.id), { recursive: true })
    jobs.writeJob(stale)
    jobs.acquireLease(stale)
    const [go, ready] = [join(tmp, `race-${round}-go`), join(tmp, `race-${round}-ready-`)]
    const racers = Array.from({ length: 12 }, () => new Promise((resolve) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', RACER, worktree, go, ready],
        { env: { ...ENV, JOBS_URL: pathToFileURL(join(PLUGIN, 'delegate', 'jobs.mjs')).href }, stdio: ['ignore', 'pipe', 'inherit'] })
      let text = ''
      child.stdout.on('data', (chunk) => { text += chunk })
      child.on('close', () => resolve(text.trim()))
    }))
    await until(() => readdirSync(tmp).filter((name) => name.startsWith(`race-${round}-ready-`)).length === 12, 30_000)
    writeFileSync(go, '')
    const results = await Promise.all(racers)
    const won = results.filter((line) => line.startsWith('won ')).map((line) => line.slice(4))
    assert.equal(won.length, 1, `round ${round}: ${results.join(' | ')}`)
    const leaseDir = join(state, 'leases', createHash('sha256').update(worktree).digest('hex'))
    assert.deepEqual(readdirSync(leaseDir), won, `round ${round}: the lease directory names its one holder`)
    assert.ok(results.every((line) => line.startsWith('won ') || line === 'lost WORKSPACE_BUSY'), results.join(' | '))
  }
  ok('twelve admissions racing over one stale lease leave exactly one holder, eight rounds running')

  // A write job still queued past its grace: a new writer takes its lease, and its runner, arriving
  // late, must find the job already settled rather than start a second writer.
  const late = { id: randomUUID(), host: 'claude', target: 'codex', mode: 'task', access: 'workspace-write', cwd: repo, worktree: repo,
    model: 'gpt-fake', effort: 'low', status: 'queued', createdAt: new Date(Date.now() - 120_000).toISOString(), endedAt: null,
    timeBudgetSeconds: 60, maxTurns: null, maxBudgetUsd: null, parentJobId: null, resumeThreadId: null, sessionId: null, threadId: null,
    requestPreview: 'late', baseSha: null, headSha: null, hasSchema: false, servedModel: null, output: null, structured: null, commandFailures: 0, error: null }
  mkdirSync(jobs.jobDir(late.id), { recursive: true })
  writeFileSync(jobPath(late.id, 'prompt.txt'), 'FLOW_FAKE_MODE=happy late')
  jobs.writeJob(late)
  jobs.acquireLease(late)
  const taker = await start(claudeHost, { prompt: 'FLOW_FAKE_MODE=happy', access: 'workspace-write' })
  assert.equal(taker.job.status, 'succeeded', JSON.stringify(taker.job.error))
  assert.deepEqual([readJob(late.id).status, readJob(late.id).error?.kind], ['failed', 'RUNNER_LOST'])
  spawnSync(process.execPath, [MAIN, 'run', '--job', late.id], { env: ENV })
  assert.equal(fakeCall(late.id), null, 'the late runner started a provider in a worktree another writer held')
  assert.equal(readJob(late.id).status, 'failed')
  ok('a queued writer past its grace is claimed and settled before its lease goes, so its late runner never starts')

  // A runner records its job's TMPDIR while the job is still queued, then makes it, then marks the
  // job running. One that dies between the last two leaves a queued record naming a directory that
  // exists, under a claim whose holder is dead. Settling the job past its grace removes it.
  const starting = { ...late, id: randomUUID(), access: 'read-only', tmpDir: null }
  starting.tmpDir = jobs.tmpPath(starting.id)
  mkdirSync(jobs.jobDir(starting.id), { recursive: true })
  jobs.writeJob(starting)
  jobs.makeTmp(starting.tmpDir)
  writeFileSync(join(starting.tmpDir, 'left'), '')
  writeFileSync(jobPath(starting.id, 'claim'), JSON.stringify({ pid: deadPid, start: '1' }))
  const neverRan = await claudeHost.call('delegation_result', { jobId: starting.id })
  assert.deepEqual([neverRan.job.status, neverRan.job.error?.kind], ['failed', 'RUNNER_LOST'], JSON.stringify(neverRan))
  assert.equal(existsSync(starting.tmpDir), false, 'a runner that died before it marked its job running left its TMPDIR behind')
  ok('a runner that dies after it made its job\'s TMPDIR but before the job ran leaves the path on record, and settling the job removes the directory')

  // The doctor's handshake, driven directly so the fakes' records survive it: each transport does
  // what a job does before its prompt, on a read-only job's containment, reports the catalog and
  // the read-back, sends no prompt, and leaves no provider behind.
  const doctorCheck = async (transport, name, mode) => {
    const label = `doctor-${name}-${mode}`
    const tmpDir = join(tmp, label)
    mkdirSync(tmpDir)
    mkdirSync(jobPath(label), { recursive: true })
    writeFileSync(jobPath(label, 'prompt.txt'), `FLOW_FAKE_MODE=${mode}`)
    const env = { ...ENV, TMPDIR: tmpDir, FLOW_DELEGATION_DEPTH: '1', FLOW_DELEGATION_JOB: label }
    const report = await transport.check({ cwd: repo, bin: join(fakeBin, name), env })
    const call = fakeCall(label)
    assert.ok(await until(() => !alive(call.pid)), `${name} ${mode}: the provider outlived the doctor`)
    return { report, call, tmpDir }
  }
  const everyEffort = ['low', 'medium', 'high', 'xhigh', 'max']
  const codexDoctor = await doctorCheck(codexTransport, 'codex', 'happy')
  const doctorThread = codexDoctor.call.requests.find((request) => request.method === 'thread/start').params
  assert.deepEqual(codexDoctor.report, {
    ok: true, protocol: ['initialize', 'model/list', 'config/read', 'thread/start', 'mcpServerStatus/list'],
    catalog: [{ id: 'gpt-fake', efforts: everyEffort }, { id: 'gpt-fake-mini', efforts: ['low', 'medium'] }, { id: 'gpt-fake-other', efforts: ['low'] }],
    profile: doctorThread.permissions, mcpServersDisabled: 3, error: null,
  })
  assert.deepEqual(codexDoctor.call.requests.map((request) => request.method),
    ['initialize', 'initialized', 'model/list', 'model/list', 'config/read', 'thread/start', 'mcpServerStatus/list', 'mcpServerStatus/list'], 'the doctor went past the read-back')
  assert.match(doctorThread.permissions, PROFILE_NAME)
  assert.deepEqual([doctorThread.ephemeral, doctorThread.cwd, doctorThread.runtimeWorkspaceRoots, doctorThread.config.default_permissions,
    doctorThread.allowProviderModelFallback, doctorThread.approvalPolicy, 'model' in doctorThread, 'developerInstructions' in doctorThread],
  [true, repo, [repo], doctorThread.permissions, false, 'never', false, false])
  assert.deepEqual(doctorThread.config.permissions[doctorThread.permissions], { description: 'Flow delegated job', network: { enabled: false }, filesystem: {
    ':minimal': 'read', [repo]: 'read', [join(repo, '.git')]: 'read', [codexDoctor.call.exe]: 'read', [join(fakeBin, 'codex')]: 'read', [codexDoctor.tmpDir]: 'write',
  } }, 'the doctor thread carries a read-only job\'s profile')
  for (const name of FEATURES) assert.equal(doctorThread.config[`features.${name}`], false, `the doctor thread left features.${name} on`)
  assert.deepEqual([doctorThread.config.memories, doctorThread.config.apps, doctorThread.config.mcp_servers],
    [{ use_memories: false, generate_memories: false }, { _default: { enabled: false } }, { hostDocs: { enabled: false }, nodeRepl: { enabled: false }, repoProbe: { enabled: false } }])
  const claudeDoctor = await doctorCheck(claudeTransport, 'claude', 'happy')
  assert.deepEqual(claudeDoctor.report, {
    ok: true, protocol: ['initialize', 'mcp_status'],
    catalog: [{ id: 'default', resolvedModel: 'claude-fake-1', efforts: everyEffort }, { id: 'sonnet', resolvedModel: 'claude-fake-1', efforts: everyEffort },
      { id: 'opus', resolvedModel: 'claude-fake-opus-2', efforts: everyEffort }, { id: 'claude-fake-mini', resolvedModel: 'claude-fake-mini', efforts: ['low', 'medium'] },
      { id: 'haiku', resolvedModel: 'claude-fake-haiku-0', efforts: [] }],
    profile: null, mcpServersDisabled: 0, error: null,
  })
  assert.deepEqual(claudeDoctor.call.frames.map((frame) => frame.request?.subtype ?? frame.type), ['initialize', 'mcp_status'], 'the doctor wrote a user message')
  const doctorArgv = claudeDoctor.call.argv
  const doctorFlag = (name) => doctorArgv[doctorArgv.indexOf(name) + 1]
  assert.deepEqual(doctorArgv.slice(0, 7), ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--replay-user-messages'])
  assert.deepEqual([doctorFlag('--setting-sources'), doctorFlag('--permission-mode'), doctorFlag('--tools'), doctorArgv.includes('--strict-mcp-config')], ['', 'dontAsk', 'Read,Grep,Glob,Bash', true])
  const doctorSandbox = JSON.parse(doctorFlag('--settings')).sandbox.filesystem
  assert.deepEqual([doctorSandbox.denyWrite, doctorSandbox.allowWrite], [[repo], [claudeDoctor.tmpDir]], 'the doctor CLI carries a read-only job\'s sandbox, writing its TMPDIR alone')
  for (const name of ['--model', '--effort', '--session-id', '--resume', '--append-system-prompt-file']) assert.ok(!doctorArgv.includes(name), `the doctor CLI took ${name}`)
  ok('the doctor handshake runs each transport up to the read-back on a read-only job\'s containment, reports the catalog, the profile and the disabled servers, and sends no turn/start and no user message')

  // A step that fails is typed, protocol stops before it, and nothing is sent after it: a profile
  // the thread ignores, an MCP server left reachable, and a CLI whose protocol moved.
  for (const [transport, name, mode, kind, protocol, details] of [
    [codexTransport, 'codex', 'profile-ignored', 'ISOLATION', ['initialize', 'model/list', 'config/read'], { profile: ':read-only' }],
    [codexTransport, 'codex', 'profile-widened', 'ISOLATION', ['initialize', 'model/list', 'config/read'], (call) => widenedFor(call)],
    [codexTransport, 'codex', 'mcp-leak', 'ISOLATION', ['initialize', 'model/list', 'config/read', 'thread/start'], { servers: ['pluginDocs'] }],
    [codexTransport, 'codex', 'drift', 'PROVIDER_ERROR', ['initialize'], undefined],
    [claudeTransport, 'claude', 'mcp-leak', 'ISOLATION', ['initialize'], { servers: ['hostDocs'] }],
    [claudeTransport, 'claude', 'drift', 'PROVIDER_ERROR', [], undefined]]) {
    const { report, call } = await doctorCheck(transport, name, mode)
    assert.deepEqual([report.ok, report.error?.kind, report.protocol, report.error?.details], [false, kind, protocol, typeof details === 'function' ? details(call) : details], `${name} ${mode}: ${JSON.stringify(report)}`)
    const sent = name === 'codex' ? call.requests.filter((request) => request.method === 'turn/start') : call.frames.filter((frame) => frame.type === 'user')
    assert.deepEqual(sent, [], `${name} ${mode}: the doctor sent a prompt`)
  }
  ok('a doctor handshake that meets an ignored or widened profile, a reachable MCP server or a moved protocol step fails with a typed kind, names the steps that passed, and sends no prompt')

  const doctor = await claudeHost.call('delegation_doctor', {})
  assert.equal(doctor.ok, true)
  assert.deepEqual([doctor.host, doctor.target, doctor.provider.version, doctor.roots], ['claude', 'codex', 'codex-cli 0.0.0-fake', [repo]])
  assert.deepEqual([doctor.transport.ok, doctor.transport.mcpServersDisabled, doctor.transport.catalog.map((model) => model.id)],
    [true, 3, ['gpt-fake', 'gpt-fake-mini', 'gpt-fake-other']])
  assert.match(doctor.transport.profile, PROFILE_NAME)
  assert.equal(doctor.summary, `codex codex-cli 0.0.0-fake ready: 3 model(s) listed, profile ${doctor.transport.profile}, 3 MCP server(s) disabled, no turn`)
  // Each doctor handshake gets a private TMPDIR made the way a job's is, and removes it.
  const doctorTmpGone = (who) => {
    const given = fakeCall('doctor').env.TMPDIR
    assert.deepEqual([dirname(given), /^flow-doctor-[0-9a-f]{8}$/.test(basename(given))], [TMP_ROOT, true], `the ${who} doctor's TMPDIR is ${given}`)
    assert.equal(existsSync(given), false, `the ${who} doctor left its TMPDIR behind`)
  }
  doctorTmpGone('Codex')
  const claudeDoctorCall = await codexHost.call('delegation_doctor', {})
  assert.deepEqual([claudeDoctorCall.ok, claudeDoctorCall.provider.auth.method, claudeDoctorCall.transport.protocol, claudeDoctorCall.transport.profile,
    claudeDoctorCall.transport.catalog.find((model) => model.id === 'opus').resolvedModel], [true, 'claude.ai', ['initialize', 'mcp_status'], null, 'claude-fake-opus-2'])
  assert.ok(!claudeDoctorCall.text.includes('secret@example.invalid'), 'the doctor repeated the account email')
  doctorTmpGone('Claude')
  const bare = await connect({ host: 'claude', cwd: repo, env: { CLAUDE_PROJECT_DIR: repo, PATH: pathWith() } })
  const bareDoctor = await bare.call('delegation_doctor', {})
  assert.deepEqual([bareDoctor.error.kind, bareDoctor.transport], ['PROVIDER_NOT_INSTALLED', null])
  assert.equal((await start(bare, { prompt: 'x' })).job.error.kind, 'PROVIDER_NOT_INSTALLED')
  bare.close()
  // A CLI that is installed and signed in but does not speak the protocol, like one from before
  // app-server or --replay-user-messages: the doctor is not ok, and its kind is typed. The CLI's
  // stderr reaches server.log and never the result.
  const oldBin = join(tmp, 'old-bin')
  mkdirSync(oldBin)
  writeFileSync(join(oldBin, 'codex'), '#!/bin/sh\ncase "$1" in\n  --version) echo "codex-cli 0.0.1-old" ;;\n  login) echo "Logged in using ChatGPT" >&2 ;;\n  *) echo "OLD-CLI-STDERR unrecognized subcommand $1" >&2; exit 2 ;;\nesac\n', { mode: 0o755 })
  writeFileSync(join(oldBin, 'claude'), '#!/bin/sh\ncase "$1" in\n  --version) echo "0.0.1-old (Claude Code)" ;;\n  auth) echo \'{"loggedIn":true,"authMethod":"claude.ai"}\' ;;\n  *) echo "OLD-CLI-STDERR unknown option $1" >&2; exit 1 ;;\nesac\n', { mode: 0o755 })
  for (const [host, who] of [['claude', 'The Codex App Server'], ['codex', 'Claude']]) {
    const old = await connect({ host, cwd: repo, env: { CLAUDE_PROJECT_DIR: repo, PATH: pathWith(oldBin) } })
    const report = await old.call('delegation_doctor', {})
    assert.deepEqual([report.ok, report.error?.kind, report.transport.ok, report.transport.protocol, report.provider.auth.loggedIn], [false, 'PROVIDER_ERROR', false, [], true], JSON.stringify(report))
    assert.equal(report.error.message, `${who} exited before it answered initialize; server.log in the state directory has its stderr.`)
    assert.ok(!report.text.includes('OLD-CLI-STDERR'), 'provider stderr reached the doctor result')
    old.close()
  }
  assert.equal(readFileSync(join(state, 'server.log'), 'utf8').match(/doctor handshake failed: .*OLD-CLI-STDERR/g)?.length, 2, 'the old CLIs\' stderr is not in server.log')
  ok('the doctor reports version, sign-in, roots and the transport handshake without the account identity, removes its TMPDIR, and types a missing provider or one whose handshake fails, keeping its stderr out of the result')

  // The 2026-07-28 era, chosen per request. Discovery answers the same shape in both eras.
  const DISCOVERED = { resultType: 'complete', supportedVersions: [MODERN], capabilities: { tools: {}, extensions: { [TASKS]: {} } },
    _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'flow-delegate', version: VERSION } } }
  const modern = await connect({ host: 'claude', cwd: repo, env: { CLAUDE_PROJECT_DIR: repo }, era: 'modern' })
  assert.deepEqual((await modern.request('server/discover')).result, DISCOVERED)
  assert.deepEqual((await claudeHost.request('server/discover')).result, DISCOVERED)
  assert.deepEqual((await modern.raw('server/discover')).result, DISCOVERED)
  modern.noOutbound()
  ok('discover-shape')

  // A modern version other than 2026-07-28 is refused before dispatch, so no job is admitted.
  const before = jobIds()
  // The empty string is a string the server does not support, so it is -32022 with requested "" and
  // not a malformed one; a non-string version is -32602 (malformed-modern-meta).
  for (const requested of ['2099-01-01', '']) {
    const future = { [META_VERSION]: requested, [META_CLIENT]: { name: 'smoke', version: '0' }, [META_CAPABILITIES]: {} }
    for (const [method, params] of [['server/discover', { _meta: future }],
      ['tools/call', { name: 'delegate_to_codex', arguments: startArgs(modern, { prompt: 'FLOW_FAKE_MODE=happy' }), _meta: future }]]) {
      const { error, result } = await modern.raw(method, params)
      assert.equal(result, undefined, `${method} answered an unsupported version ${JSON.stringify(requested)}`)
      assert.deepEqual([error.code, error.data], [-32022, { supported: [MODERN], requested }], `${method} ${JSON.stringify(requested)}: ${JSON.stringify(error)}`)
    }
  }
  assert.deepEqual(jobIds(), before, 'an unsupported version admitted a job')
  modern.noOutbound()
  ok('unsupported-version')

  // The modern _meta fields the server reads are checked, and no others: clientCapabilities is
  // required, clientInfo needs a string name and version when present, and experimental, the
  // extensions map and every entry of either are objects, never an array or null. Each input is
  // refused before dispatch, on a tool call and on a task method whose id names a visible job. A
  // non-object _meta is not here: it cannot carry the version key, so it is legacy
  // (legacy-meta-non-object-unchanged). The positive control below sends malformed fields the
  // server does not read, which dispatch.
  const capabilitiesOf = (capabilities) => ({ [META_VERSION]: MODERN, [META_CAPABILITIES]: capabilities })
  const infoOf = (clientInfo) => ({ ...capabilitiesOf({}), [META_CLIENT]: clientInfo })
  const UNKNOWN = 'com.example/unknown'
  for (const meta of [{ [META_VERSION]: 20260728 }, { [META_VERSION]: MODERN }, { [META_VERSION]: MODERN, [META_CLIENT]: { name: 'smoke', version: '0' } },
    capabilitiesOf('x'), capabilitiesOf({ extensions: 'invalid' }), capabilitiesOf({ extensions: [] }),
    capabilitiesOf({ extensions: { [TASKS]: [] } }), capabilitiesOf({ extensions: { [TASKS]: null } }),
    capabilitiesOf({ extensions: { [UNKNOWN]: null } }), capabilitiesOf({ extensions: { [UNKNOWN]: [] } }), capabilitiesOf({ extensions: { [UNKNOWN]: 'x' } }),
    capabilitiesOf({ experimental: [] }), capabilitiesOf({ experimental: 'x' }), capabilitiesOf({ experimental: null }),
    capabilitiesOf({ experimental: { smoke: null } }), capabilitiesOf({ experimental: { smoke: [] } }),
    infoOf('x'), infoOf([]), infoOf(null), infoOf({}), infoOf({ name: 'smoke' }), infoOf({ version: '0' }),
    infoOf({ name: 1, version: '0' }), infoOf({ name: 'smoke', version: 1 }), infoOf({ name: null, version: null })]) {
    for (const [method, params] of [['tools/call', { name: 'delegation_doctor', arguments: {} }], ['tasks/get', { taskId: timed.job.id }]]) {
      const { error, result } = await modern.raw(method, { ...params, _meta: meta })
      assert.deepEqual([result, error?.code, /^Invalid params: /.test(error?.message)], [undefined, -32602, true], `${method} ${JSON.stringify(meta)}: ${JSON.stringify(error ?? result)}`)
    }
  }
  // The control: an extension the server does not know, with object settings, is accepted.
  const unknownExtension = capabilitiesOf({ experimental: { smoke: {} }, extensions: { [UNKNOWN]: {} } })
  const controlCall = await modern.raw('tools/call', { name: 'delegation_doctor', arguments: {}, _meta: unknownExtension })
  assert.deepEqual([controlCall.error, controlCall.result?.resultType], [undefined, 'complete'], `tools/call with an unknown extension: ${JSON.stringify(controlCall)}`)
  const controlTask = await modern.raw('tasks/get', { taskId: timed.job.id, _meta: unknownExtension })
  assert.equal(controlTask.error?.code, -32021, `tasks/get with an unknown extension was refused before dispatch: ${JSON.stringify(controlTask)}`)
  // The second control: fields the server never reads pass through even when malformed.
  const unread = { [META_VERSION]: MODERN, [META_CLIENT]: { name: 'smoke', version: '0', title: 7 }, [META_CAPABILITIES]: { roots: null } }
  const unreadCall = await modern.raw('tools/call', { name: 'delegation_doctor', arguments: {}, _meta: unread })
  assert.deepEqual([unreadCall.error, unreadCall.result?.resultType], [undefined, 'complete'], `tools/call with unread fields malformed: ${JSON.stringify(unreadCall)}`)
  const unreadTask = await modern.raw('tasks/get', { taskId: timed.job.id, _meta: unread })
  assert.equal(unreadTask.error?.code, -32021, `tasks/get with unread fields malformed was refused before dispatch: ${JSON.stringify(unreadTask)}`)
  modern.noOutbound()
  ok('malformed-modern-meta')

  // A _meta that is no object cannot carry the version key, so the request is legacy and is answered
  // as it always was.
  for (const meta of [null, [], 'x']) {
    assert.deepEqual((await claudeHost.raw('ping', { _meta: meta })).result, {}, `ping with _meta ${JSON.stringify(meta)}`)
  }
  ok('legacy-meta-non-object-unchanged')

  // Two named legacy exceptions, both for forms that violate JSON-RPC. The base server dispatched a
  // message with no id as a request, so an id-less ping, initialize or tools/call got a reply with
  // no id; it answers nothing now. It treated a notifications/cancelled that carries an id as the
  // notification and sent no reply; it answers -32601 now, like any unknown method, and aborts
  // nothing. The fence is a normal ping with an id: the server reads its input in order, and all
  // three id-less forms (an unknown tool name makes tools/call answer at once) would reply before it.
  const idless = claudeHost.transcript.length
  for (const [method, params] of [['ping', {}], ['initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'idless', version: '0' } }],
    ['tools/call', { name: 'no_such_tool', arguments: {} }]]) claudeHost.write({ method, params })
  const fence = await claudeHost.raw('ping')
  assert.deepEqual(claudeHost.transcript.slice(idless).filter(({ dir }) => dir === 'server').map(({ message }) => message),
    [{ jsonrpc: '2.0', id: fence.id, result: {} }], 'an id-less message was answered')
  const inFlightBefore = jobIds()
  const inFlight = claudeHost.callMessage('delegate_to_codex', startArgs(claudeHost, { prompt: 'FLOW_FAKE_MODE=hang' }))
  const inFlightId = claudeHost.next
  const newJob = () => jobIds().find((id) => !inFlightBefore.includes(id))
  const inFlightJob = await until(() => newJob() && fakeCall(newJob())?.childPid && newJob())
  assert.ok(inFlightJob, 'the in-flight call admitted no running job')
  const misidentified = await claudeHost.raw('notifications/cancelled', { requestId: inFlightId, reason: 'smoke' })
  assert.deepEqual([misidentified.result, misidentified.error], [undefined, { code: -32601, message: 'Method not found: notifications/cancelled' }], JSON.stringify(misidentified))
  await sleep(500)
  assert.deepEqual([existsSync(jobPath(inFlightJob, 'cancel')), readJob(inFlightJob).status], [false, 'running'], 'a notifications/cancelled that carries an id aborted the call')
  assert.equal((await claudeHost.call('delegation_cancel', { jobId: inFlightJob })).job.status, 'cancelled')
  const inFlightDone = await inFlight
  assert.deepEqual([inFlightDone.id, inFlightDone.result?.structuredContent?.job?.status], [inFlightId, 'cancelled'], 'the call was aborted instead of answered')
  ok('legacy-idless-and-misidentified-forms')

  const modernInit = await modern.request('initialize', { protocolVersion: MODERN, capabilities: {}, clientInfo: { name: 'smoke', version: '0' } })
  assert.deepEqual(modernInit.error, { code: -32601, message: 'Method not found: initialize' })
  modern.noOutbound()
  ok('modern-initialize-rejected')

  // One connection, both eras, both orders: each reply reports its own request's era, identity and
  // capabilities, and a modern request never writes what a legacy one reads. Every request carries
  // a capability set of its own. The legacy set names the tasks extension, which a legacy request
  // still never counts as declared, and no roots, so no request goes to this modern client.
  const interleaved = await connect({ host: 'claude', cwd: repo, env: { CLAUDE_PROJECT_DIR: repo }, era: 'modern' })
  const doctorOf = (client, options) => client.call('delegation_doctor', {}, options)
  const contextOf = (report) => [report.client.era, report.client.protocolVersion, report.client.clientInfo, report.client.capabilities, report.tasks.declaredOnThisCall]
  const SMOKE = { name: 'smoke', version: '0' }
  const OTHER = { name: 'interleaved', version: '1' }
  const DECLARING = { extensions: { [TASKS]: {} } }
  const ROOTED = { roots: {}, experimental: { smoke: {} } }
  const NEGOTIATED = { sampling: {}, extensions: { [TASKS]: {} } }
  assert.deepEqual(contextOf(await doctorOf(interleaved, { capabilities: DECLARING })), ['modern', MODERN, SMOKE, DECLARING, true])
  assert.deepEqual(contextOf(await doctorOf(interleaved, { era: 'legacy' })), ['legacy', null, null, {}, false], 'a modern request wrote the legacy globals')
  const lateInit = await interleaved.raw('initialize', { protocolVersion: '2025-06-18', capabilities: NEGOTIATED, clientInfo: OTHER })
  assert.equal(lateInit.result.protocolVersion, '2025-06-18')
  assert.deepEqual(contextOf(await doctorOf(interleaved, { capabilities: ROOTED })), ['modern', MODERN, SMOKE, ROOTED, false], 'initialize changed a modern request\'s context')
  assert.deepEqual(contextOf(await doctorOf(interleaved, { capabilities: DECLARING })), ['modern', MODERN, SMOKE, DECLARING, true], 'one modern request\'s capabilities reached the next')
  assert.deepEqual(contextOf(await doctorOf(interleaved, { era: 'legacy' })), ['legacy', '2025-06-18', OTHER, NEGOTIATED, false], 'a modern request overwrote what initialize negotiated')
  interleaved.close()
  ok('era-interleaved')

  // Requests of both eras and different capabilities in flight at once on one connection, after an
  // initialize: each keeps its own, and the legacy context afterwards is still what initialize
  // negotiated.
  const concurrent = await connect({ host: 'claude', cwd: repo, env: { CLAUDE_PROJECT_DIR: repo }, era: 'modern' })
  await concurrent.raw('initialize', { protocolVersion: '2025-03-26', capabilities: NEGOTIATED, clientInfo: OTHER })
  const reports = await Promise.all([doctorOf(concurrent, { capabilities: DECLARING }), doctorOf(concurrent, { era: 'legacy' }), doctorOf(concurrent, { capabilities: ROOTED })])
  assert.deepEqual(reports.map(contextOf), [['modern', MODERN, SMOKE, DECLARING, true], ['legacy', '2025-03-26', OTHER, NEGOTIATED, false], ['modern', MODERN, SMOKE, ROOTED, false]])
  assert.deepEqual(contextOf(await doctorOf(concurrent, { era: 'legacy' })), ['legacy', '2025-03-26', OTHER, NEGOTIATED, false], 'concurrent modern requests changed what initialize negotiated')
  concurrent.close()
  ok('era-concurrent')

  // Modern roots are CLAUDE_PROJECT_DIR alone, and no roots/list is sent even when the request
  // advertises roots.
  assert.equal((await start(modern, { prompt: 'FLOW_FAKE_MODE=happy' })).job.status, 'succeeded')
  modern.noOutbound()
  ok('modern-fixed-roots')
  const modernListed = await connect({ host: 'claude', cwd: repo, env: { CLAUDE_PROJECT_DIR: repo }, roots: [other], era: 'modern' })
  const outsideModern = await start(modernListed, { prompt: 'x', cwd: other })
  assert.deepEqual([outsideModern.ok, outsideModern.error?.kind], [false, 'OUTSIDE_ROOTS'], JSON.stringify(outsideModern))
  assert.equal(modernListed.transcript.some(({ dir, message }) => dir === 'server' && message.method === 'roots/list'), false, 'a modern request was asked for roots')
  modernListed.noOutbound()
  ok('modern-outside-roots')
  const modernBare = await connect({ host: 'claude', cwd: repo, era: 'modern' })
  const noRootsModern = await start(modernBare, { prompt: 'x' })
  assert.deepEqual([noRootsModern.ok, noRootsModern.error?.kind], [false, 'NO_ROOTS'], JSON.stringify(noRootsModern))
  modernBare.close()
  ok('modern-no-roots')

  // A modern call that does not declare the extension waits as a legacy call does, and its envelope
  // has the same shape.
  const modernSync = await modern.callMessage('delegate_to_codex', startArgs(modern, { prompt: 'FLOW_FAKE_MODE=happy' }))
  const legacySync = await claudeHost.callMessage('delegate_to_codex', startArgs(claudeHost, { prompt: 'FLOW_FAKE_MODE=happy' }))
  const { resultType, ...modernCall } = modernSync.result
  assert.equal(resultType, 'complete')
  assert.deepEqual(Object.keys(modernCall), Object.keys(legacySync.result))
  assert.deepEqual(Object.keys(modernCall.structuredContent), Object.keys(legacySync.result.structuredContent))
  assert.deepEqual(Object.keys(modernCall.structuredContent.job), Object.keys(legacySync.result.structuredContent.job))
  assert.deepEqual([modernCall.structuredContent.job.status, modernCall.isError], [legacySync.result.structuredContent.job.status, legacySync.result.isError])
  modern.noOutbound()
  ok('modern-sync-envelope')

  // The doctor labels the calling request: its era and identity, whether it declared the tasks
  // extension, and where its roots came from.
  const legacyDoctor = await doctorOf(claudeHost)
  assert.deepEqual([legacyDoctor.client, legacyDoctor.tasks, legacyDoctor.rootsSource],
    [{ era: 'legacy', protocolVersion: '2025-06-18', clientInfo: SMOKE, capabilities: {} }, { served: true, declaredOnThisCall: false }, 'fixed'])
  const legacyListed = await connect({ host: 'claude', cwd: repo, env: { CLAUDE_PROJECT_DIR: repo }, roots: [repo] })
  const listedDoctor = await doctorOf(legacyListed)
  assert.deepEqual([listedDoctor.client.capabilities, listedDoctor.tasks.declaredOnThisCall, listedDoctor.rootsSource], [{ roots: {} }, false, 'roots/list'])
  legacyListed.close()
  ok('doctor-legacy-context')
  const declaring = await doctorOf(modernListed, { tasks: true })
  assert.deepEqual([declaring.client, declaring.tasks, declaring.rootsSource],
    [{ era: 'modern', protocolVersion: MODERN, clientInfo: SMOKE, capabilities: { roots: {}, extensions: { [TASKS]: {} } } }, { served: true, declaredOnThisCall: true }, 'fixed'])
  const undeclared = await doctorOf(modern)
  assert.deepEqual([undeclared.client.capabilities, undeclared.tasks.declaredOnThisCall, undeclared.rootsSource], [{}, false, 'fixed'])
  modernListed.close()
  modern.close()
  ok('doctor-modern-context')

  // Tasks. A modern delegate call that declares the extension and names no waitSeconds gets the
  // admitted job as a task; every other call keeps its synchronous answer.
  const INTERNAL_TEXT = 'The delegate server failed; server.log in the state directory has the detail.'
  const tasks = await connect({ host: 'claude', cwd: repo, env: { CLAUDE_PROJECT_DIR: repo }, era: 'modern' })
  const createTask = (client, args, options) => client.createTask(`delegate_to_${client.target ?? 'codex'}`, startArgs(client, args), options)
  // A provider that answers no interrupt and ignores SIGTERM: its cancel acknowledges at once and
  // its stop runs every timeout, so it runs beside the rest.
  const stubbornTask = (await createTask(tasks, { prompt: 'FLOW_FAKE_MODE=hang-stubborn' })).result
  const stubbornCancelled = (async () => {
    assert.ok(await until(() => readJob(stubbornTask.taskId).turnOpen), 'the stubborn task\'s turn never opened')
    const asked = Date.now()
    const ack = await tasks.tasksCancel(stubbornTask.taskId)
    return { ack, ms: Date.now() - asked, done: await tasks.settled(stubbornTask.taskId, 150_000) }
  })()

  const happyTask = await createTask(tasks, { prompt: 'FLOW_FAKE_MODE=happy' })
  assert.equal(happyTask.result?.resultType, 'task', JSON.stringify(happyTask))
  const undeclaredCall = await createTask(tasks, { prompt: 'FLOW_FAKE_MODE=happy' }, { tasks: false })
  assert.deepEqual([undeclaredCall.result.resultType, undeclaredCall.result.structuredContent.job.status], ['complete', 'succeeded'])
  // A legacy request never gets a task, even when initialize named the extension.
  const legacyTasks = new Client({ host: 'claude', cwd: repo, env: { CLAUDE_PROJECT_DIR: repo } })
  await legacyTasks.raw('initialize', { protocolVersion: '2025-11-25', capabilities: { extensions: { [TASKS]: {} } }, clientInfo: { name: 'smoke', version: '0' } })
  const legacyCall = await legacyTasks.callMessage('delegate_to_codex', startArgs(legacyTasks, { prompt: 'FLOW_FAKE_MODE=happy' }))
  assert.deepEqual([legacyCall.result.resultType, legacyCall.result.structuredContent.job.status], [undefined, 'succeeded'])
  legacyTasks.close()
  tasks.noOutbound()
  ok('task-only-when-wait-absent')

  const zeroWait = await createTask(tasks, { prompt: 'FLOW_FAKE_MODE=happy', waitSeconds: 0 })
  assert.deepEqual([zeroWait.result.resultType, 'taskId' in zeroWait.result, zeroWait.result.structuredContent.ok], ['complete', false, true])
  assert.ok(['queued', 'running', 'succeeded'].includes(zeroWait.result.structuredContent.job.status))
  ok('task-wait-zero-sync')
  const positiveWait = await createTask(tasks, { prompt: 'FLOW_FAKE_MODE=happy', waitSeconds: 60 })
  assert.deepEqual([positiveWait.result.resultType, 'taskId' in positiveWait.result, positiveWait.result.structuredContent.job.status], ['complete', false, 'succeeded'])
  ok('task-wait-positive-sync')

  const beforeRefusal = jobIds()
  const refusedTask = await createTask(tasks, { prompt: 'FLOW_FAKE_MODE=happy', cwd: other })
  assert.deepEqual([refusedTask.result.resultType, refusedTask.result.isError, refusedTask.result.structuredContent.error.kind], ['complete', true, 'OUTSIDE_ROOTS'])
  assert.deepEqual(jobIds(), beforeRefusal, 'a refused task left a job directory')
  tasks.noOutbound()
  ok('task-refusal-sync')

  for (const [name, args] of [['delegation_result', { jobId: positiveWait.result.structuredContent.job.id }], ['delegation_cancel', { jobId: positiveWait.result.structuredContent.job.id }],
    ['delegation_steer', { jobId: positiveWait.result.structuredContent.job.id, prompt: 'x' }], ['delegation_doctor', {}]]) {
    const answer = await tasks.createTask(name, args)
    assert.equal(answer.result?.resultType, 'complete', `${name}: ${JSON.stringify(answer)}`)
    assert.ok(Array.isArray(answer.result.content) && !('taskId' in answer.result), `${name} returned a task`)
  }
  ok('task-other-tools-sync')

  const discovering = await connect({ host: 'claude', cwd: repo, env: { CLAUDE_PROJECT_DIR: repo }, era: 'modern' })
  assert.equal((await discovering.request('server/discover')).result.resultType, 'complete')
  const afterDiscover = await createTask(discovering, { prompt: 'FLOW_FAKE_MODE=happy' }, { tasks: false })
  assert.deepEqual([afterDiscover.result.resultType, afterDiscover.result.structuredContent.job.status], ['complete', 'succeeded'])
  discovering.close()
  ok('discover-not-sticky')

  // The task is the job: the same id, the record's timestamps, the retention floor, and, once it
  // ends, the synchronous result of the same job.
  const created = happyTask.result
  const ISO = (value) => typeof value === 'string' && new Date(value).toISOString() === value
  assert.deepEqual(Object.keys(created).sort(), ['createdAt', 'lastUpdatedAt', 'pollIntervalMs', 'resultType', 'status', 'statusMessage', 'taskId', 'ttlMs'])
  assert.ok(typeof created.taskId === 'string' && created.taskId.length <= 128 && /^[\x20-\x7e]+$/.test(created.taskId), created.taskId)
  assert.equal(readJob(created.taskId).id, created.taskId, 'the task id is not a job id')
  assert.deepEqual([created.status, created.statusMessage, created.createdAt, created.lastUpdatedAt], ['working', 'queued', readJob(created.taskId).createdAt, readJob(created.taskId).createdAt])
  assert.ok(ISO(created.createdAt) && ISO(created.lastUpdatedAt))
  assert.equal(created.ttlMs, RETENTION_MS)
  assert.ok(created.pollIntervalMs === 1000 && created.pollIntervalMs >= 250 && created.pollIntervalMs <= 30_000)
  const happyDone = await tasks.settled(created.taskId)
  assert.deepEqual([happyDone.result.resultType, happyDone.result.status, happyDone.result.statusMessage, 'pollIntervalMs' in happyDone.result],
    ['complete', 'completed', 'succeeded', false], JSON.stringify(happyDone))
  const control = await claudeHost.callMessage('delegation_result', { jobId: created.taskId, events: 0 })
  assert.deepEqual(happyDone.result.result, control.result, 'the completed task\'s result is not the synchronous result of its job')
  assert.equal(happyDone.result.result.structuredContent.ok, true)
  tasks.noOutbound()
  ok('task-happy-path')

  // Every job status: working while queued or running, completed with the isError envelope for
  // every terminal failure, and a terminal projection that never changes. Each completed task's
  // result is the whole CallToolResult a synchronous delegation_result returns for its job: content,
  // the summary-first text, structuredContent with any partial output and commandFailures, isError.
  const sameAsSync = async (done, label) => {
    const control = await claudeHost.callMessage('delegation_result', { jobId: done.taskId, events: 0 })
    assert.deepEqual(done.result, control.result, `${label}: the completed task's result is not the synchronous result of its job`)
  }
  const terminal = async (args, status, kind) => {
    const begun = (await createTask(tasks, args)).result
    const done = (await tasks.settled(begun.taskId)).result
    assert.deepEqual([done.status, done.result.isError ?? false, done.result.structuredContent.job.status, done.result.structuredContent.job.error?.kind ?? null],
      ['completed', status !== 'succeeded', status, kind], JSON.stringify(done))
    return done
  }
  await sameAsSync(await terminal({ prompt: 'FLOW_FAKE_MODE=refusal' }, 'failed', 'REFUSAL'), 'refusal')
  const cancelledTask = (await createTask(tasks, { prompt: 'FLOW_FAKE_MODE=hang' })).result
  assert.ok(await until(() => readJob(cancelledTask.taskId).turnOpen), 'the hanging task\'s turn never opened')
  assert.equal((await claudeHost.call('delegation_cancel', { jobId: cancelledTask.taskId })).job.status, 'cancelled')
  const cancelledDone = (await tasks.tasksGet(cancelledTask.taskId)).result
  assert.deepEqual([cancelledDone.status, cancelledDone.result.isError, cancelledDone.result.structuredContent.job.error.kind], ['completed', true, 'CANCELLED'])
  await sameAsSync(cancelledDone, 'cancelled')
  const orphanTask = (await createTask(tasks, { prompt: 'FLOW_FAKE_MODE=hang' })).result
  const orphanTaskCall = await until(() => fakeCall(orphanTask.taskId)?.childPid && fakeCall(orphanTask.taskId))
  process.kill(readJob(orphanTask.taskId).runnerPid, 'SIGKILL')
  await until(() => !alive(readJob(orphanTask.taskId).runnerPid))
  const orphanDone = (await tasks.settled(orphanTask.taskId)).result
  assert.deepEqual([orphanDone.status, orphanDone.result.isError, orphanDone.result.structuredContent.job.status, orphanDone.result.structuredContent.job.error.kind],
    ['completed', true, 'unknown', 'RUNNER_LOST'])
  await sameAsSync(orphanDone, 'lost runner')
  assert.ok(await until(() => !alive(orphanTaskCall.pid) && !alive(orphanTaskCall.childPid)), 'the orphaned task\'s provider group was killed')
  const record = (fields) => {
    const job = { ...late, id: randomUUID(), access: 'read-only', tmpDir: null, ...fields }
    mkdirSync(jobs.jobDir(job.id), { recursive: true })
    return jobs.writeJob(job)
  }
  const stale = record({ status: 'queued', createdAt: new Date(Date.now() - 120_000).toISOString() })
  const staleDone = (await tasks.tasksGet(stale.id)).result
  assert.deepEqual([staleDone.status, staleDone.result.isError, staleDone.result.structuredContent.job.status, staleDone.result.structuredContent.job.error.kind],
    ['completed', true, 'failed', 'RUNNER_LOST'])
  await sameAsSync(staleDone, 'never started')
  const fresh = record({ status: 'queued', createdAt: new Date().toISOString() })
  const live = record({ status: 'running', createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), runnerPid: process.pid, runnerStart: jobs.startToken(process.pid) })
  for (const [job, status] of [[fresh, 'queued'], [live, 'running']]) {
    const seen = (await tasks.tasksGet(job.id)).result
    assert.deepEqual([seen.status, seen.statusMessage, seen.pollIntervalMs, 'result' in seen], ['working', status, 1000, false], JSON.stringify(seen))
  }
  const again = (await tasks.tasksGet(stale.id)).result
  assert.deepEqual(again, staleDone, 'a terminal task\'s projection changed between polls')
  ok('task-status-map')

  // lastUpdatedAt moves from createdAt to startedAt to endedAt, and createdAt never moves.
  const timedTask = (await createTask(tasks, { prompt: 'FLOW_FAKE_MODE=slow' })).result
  const seenStamps = []
  for (const end = Date.now() + 30_000; Date.now() < end; await sleep(50)) {
    const seen = (await tasks.tasksGet(timedTask.taskId)).result
    seenStamps.push([seen.statusMessage, seen.createdAt, seen.lastUpdatedAt])
    if (seen.status === 'completed') break
  }
  const timedJob = readJob(timedTask.taskId)
  const expected = { queued: timedJob.createdAt, running: timedJob.startedAt, succeeded: timedJob.endedAt }
  assert.ok(seenStamps.every(([status, createdAt, updated]) => createdAt === timedTask.createdAt && updated === expected[status]), JSON.stringify({ seenStamps, expected }))
  assert.deepEqual([seenStamps.some(([status]) => status === 'running'), seenStamps.at(-1)[0], timedTask.lastUpdatedAt], [true, 'succeeded', timedJob.createdAt])
  ok('task-timestamps')

  // Another server on the same state directory answers for the same task the same way.
  const restarted = await connect({ host: 'claude', cwd: repo, env: { CLAUDE_PROJECT_DIR: repo }, era: 'modern' })
  for (const id of [created.taskId, timedTask.taskId]) {
    assert.deepEqual((await restarted.tasksGet(id)).result, (await tasks.tasksGet(id)).result, 'a restarted server projected the task differently')
  }
  restarted.close()
  ok('task-restart')

  // The task methods need the extension declared on the request itself, in either era, before the
  // id is looked at.
  const NEEDS_TASKS = { requiredCapabilities: { extensions: { [TASKS]: {} } } }
  for (const [method, params] of [['tasks/get', { taskId: created.taskId }], ['tasks/cancel', { taskId: created.taskId }], ['tasks/update', { taskId: created.taskId }], ['tasks/get', { taskId: 'nope' }]]) {
    const { error } = await tasks.request(method, params, { tasks: false })
    assert.deepEqual([error?.code, error?.data], [-32021, NEEDS_TASKS], `${method}: ${JSON.stringify(error)}`)
  }
  tasks.noOutbound()
  ok('tasks-missing-capability')
  for (const method of ['tasks/get', 'tasks/cancel', 'tasks/update']) {
    const { error } = await claudeHost.request(method, { taskId: created.taskId })
    assert.deepEqual([error?.code, error?.data], [-32021, NEEDS_TASKS], `${method}: ${JSON.stringify(error)}`)
  }
  ok('tasks-missing-capability-legacy')

  // An id this session cannot see gets one answer, whatever the reason. A pruned id is one that a
  // task answered for until a server started and its prune removed the job, ended past retention.
  const removed = record({ status: 'succeeded', createdAt: new Date().toISOString(), endedAt: new Date().toISOString() })
  rmSync(jobs.jobDir(removed.id), { recursive: true })
  const pastRetention = new Date(Date.now() - RETENTION_MS - 86_400_000).toISOString()
  const pruned = record({ status: 'succeeded', createdAt: pastRetention, endedAt: pastRetention })
  assert.equal((await tasks.tasksGet(pruned.id)).result?.status, 'completed', 'the job to prune was not a task before the prune')
  const pruning = await connect({ host: 'claude', cwd: repo, env: { CLAUDE_PROJECT_DIR: repo }, era: 'modern' })
  assert.equal((await pruning.request('ping')).result.resultType, 'complete')
  assert.equal(existsSync(jobs.jobDir(pruned.id)), false, 'a starting server did not prune a job ended past retention')
  const unknownAnswers = []
  for (const client of [tasks, pruning]) {
    for (const params of [{ taskId: 'nope' }, {}, { taskId: claudeRead.job.id }, { taskId: viaRoots.job.id }, { taskId: removed.id }, { taskId: pruned.id }]) {
      for (const method of ['tasks/get', 'tasks/cancel', 'tasks/update']) unknownAnswers.push(JSON.stringify((await client.request(method, params, { tasks: true })).error))
    }
  }
  pruning.close()
  assert.deepEqual([...new Set(unknownAnswers)], [JSON.stringify({ code: -32602, message: 'Unknown task' })])
  ok('tasks-unknown-id-uniform')

  // A record the lookup sees but reconcile cannot settle, because its directory refuses the write:
  // the task is failed with the fixed message, and the detail stays in server.log.
  const wedgedTask = record({ status: 'running', createdAt: new Date().toISOString(), runnerPid: deadPid, runnerStart: '1', providerPgid: null, providerStart: null })
  chmodSync(jobs.jobDir(wedgedTask.id), 0o500)
  let faulted
  let cancelFault
  try {
    faulted = await tasks.tasksGet(wedgedTask.id)
    cancelFault = await tasks.tasksCancel(wedgedTask.id)
  } finally { chmodSync(jobs.jobDir(wedgedTask.id), 0o700) }
  assert.deepEqual(faulted.result, { resultType: 'complete', taskId: wedgedTask.id, status: 'failed', statusMessage: 'failed', createdAt: wedgedTask.createdAt,
    lastUpdatedAt: wedgedTask.createdAt, ttlMs: RETENTION_MS, error: { code: -32603, message: INTERNAL_TEXT } })
  assert.deepEqual(cancelFault.error, { code: -32603, message: INTERNAL_TEXT })
  for (const answer of [faulted, cancelFault]) {
    const text = JSON.stringify(answer)
    assert.ok(!text.includes(state) && !text.includes('EACCES') && !/\n\s+at /.test(text) && !text.includes('.mjs'), `a fault leaked its detail: ${text}`)
  }
  assert.match(readFileSync(join(state, 'server.log'), 'utf8'), /internal error: Error: EACCES/)
  ok('tasks-internal-sanitized')

  // tasks/cancel writes the marker and acknowledges at once; the runner stops the job, and the
  // task completes with the CANCELLED envelope. A second cancel and a cancel of an ended task are
  // acknowledged the same way.
  const hangTask = (await createTask(tasks, { prompt: 'FLOW_FAKE_MODE=hang' })).result
  assert.ok(await until(() => readJob(hangTask.taskId).turnOpen), 'the hanging task\'s turn never opened')
  const cancelAsked = Date.now()
  const cancelAck = await tasks.tasksCancel(hangTask.taskId)
  const cancelMs = Date.now() - cancelAsked
  assert.deepEqual(cancelAck.result, { resultType: 'complete' })
  assert.ok(cancelMs < 1000, `tasks/cancel took ${cancelMs} ms`)
  assert.ok(existsSync(jobPath(hangTask.taskId, 'cancel')), 'tasks/cancel wrote no marker')
  const secondAck = await tasks.tasksCancel(hangTask.taskId)
  const hangDone = (await tasks.settled(hangTask.taskId)).result
  assert.deepEqual([hangDone.status, hangDone.result.isError, hangDone.result.structuredContent.job.status, hangDone.result.structuredContent.job.error.kind],
    ['completed', true, 'cancelled', 'CANCELLED'], JSON.stringify(hangDone))
  ok('task-cancel-hang')
  const stubbornOut = await stubbornCancelled
  assert.deepEqual(stubbornOut.ack.result, { resultType: 'complete' })
  assert.ok(stubbornOut.ms < 1000, `tasks/cancel of a stubborn job took ${stubbornOut.ms} ms`)
  assert.deepEqual([stubbornOut.done.result.status, stubbornOut.done.result.result.isError, stubbornOut.done.result.result.structuredContent.job.status],
    ['completed', true, 'cancelled'], JSON.stringify(stubbornOut.done))
  ok('task-cancel-stubborn')
  assert.deepEqual(secondAck.result, { resultType: 'complete' })
  assert.deepEqual((await tasks.tasksCancel(hangTask.taskId)).result, { resultType: 'complete' })
  assert.deepEqual((await tasks.tasksCancel(created.taskId)).result, { resultType: 'complete' })
  assert.equal(existsSync(jobPath(created.taskId, 'cancel')), false, 'a cancel of an ended task wrote a marker')
  ok('task-cancel-terminal-and-repeat')

  // A cancel that arrives after the turn completed, while the provider is still exiting, loses to
  // the native success.
  const lingerTask = (await createTask(tasks, { prompt: 'FLOW_FAKE_MODE=linger' })).result
  assert.ok(await until(() => existsSync(jobPath(lingerTask.taskId, 'events.jsonl')) && journal(lingerTask.taskId).some((event) => event.method === 'turn/completed')
    && readJob(lingerTask.taskId).status === 'running'), 'the lingering task never showed a completed turn while its runner ran')
  assert.deepEqual((await tasks.tasksCancel(lingerTask.taskId)).result, { resultType: 'complete' })
  const lingerDone = (await tasks.settled(lingerTask.taskId)).result
  assert.deepEqual([lingerDone.status, lingerDone.result.structuredContent.ok, lingerDone.result.structuredContent.job.status], ['completed', true, 'succeeded'], JSON.stringify(lingerDone))
  ok('task-cancel-race-native-success')

  // A marker that cannot be written is an error, never an acknowledgement.
  const unmarkable = record({ status: 'running', createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), runnerPid: process.pid, runnerStart: jobs.startToken(process.pid) })
  mkdirSync(jobPath(unmarkable.id, 'cancel'))
  const markFailed = await tasks.tasksCancel(unmarkable.id)
  assert.deepEqual([markFailed.result, markFailed.error], [undefined, { code: -32603, message: INTERNAL_TEXT }], JSON.stringify(markFailed))
  ok('task-cancel-marker-write-fails')

  // tasks/cancel decides from the record as read and reconciles nothing: a queued writer past its
  // grace keeps its record, its lease and its unclaimed state, and gets only the marker. The next
  // tasks/get settles it as it always did.
  const staleWriter = record({ status: 'queued', access: 'workspace-write', worktree: join(tmp, `held-${randomUUID()}`), createdAt: new Date(Date.now() - 120_000).toISOString() })
  jobs.acquireLease(staleWriter)
  const staleAsked = Date.now()
  const staleAck = await tasks.tasksCancel(staleWriter.id)
  const staleMs = Date.now() - staleAsked
  assert.deepEqual(staleAck.result, { resultType: 'complete' }, JSON.stringify(staleAck))
  assert.ok(staleMs < 1000, `tasks/cancel of a stale queued job took ${staleMs} ms`)
  assert.deepEqual(readJob(staleWriter.id), staleWriter, 'tasks/cancel settled a stale queued job')
  assert.deepEqual(leaseOf(staleWriter.worktree), [staleWriter.id], 'tasks/cancel released a lease')
  assert.deepEqual([existsSync(jobPath(staleWriter.id, 'cancel')), existsSync(jobPath(staleWriter.id, 'claim'))], [true, false], 'tasks/cancel claimed the job or wrote no marker')
  const staleWriterDone = (await tasks.tasksGet(staleWriter.id)).result
  assert.deepEqual([staleWriterDone.status, staleWriterDone.result.structuredContent.job.status, staleWriterDone.result.structuredContent.job.error.kind], ['completed', 'failed', 'RUNNER_LOST'])
  assert.deepEqual(leaseOf(staleWriter.worktree), [], 'the reconciling tasks/get kept the lease')
  ok('task-cancel-stale-queued-marker-only')

  // A running job whose runner died: the acknowledgement goes out without signalling its provider
  // group or removing its TMPDIR, which the next tasks/get then does.
  const lostGroup = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' })
  const lostGroupGone = reaped(lostGroup)
  const lostRunner = record({ status: 'running', createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), runnerPid: deadPid, runnerStart: '1', ...groupOf(lostGroup) })
  lostRunner.tmpDir = jobs.tmpPath(lostRunner.id)
  strays.push(lostRunner.tmpDir)
  jobs.makeTmp(lostRunner.tmpDir)
  jobs.writeJob(lostRunner)
  const lostAsked = Date.now()
  const lostAck = await tasks.tasksCancel(lostRunner.id)
  const lostMs = Date.now() - lostAsked
  assert.deepEqual(lostAck.result, { resultType: 'complete' }, JSON.stringify(lostAck))
  assert.ok(lostMs < 1000, `tasks/cancel of a job with a dead runner took ${lostMs} ms`)
  await sleep(300)
  assert.deepEqual([alive(lostGroup.pid), existsSync(lostRunner.tmpDir), existsSync(jobPath(lostRunner.id, 'cancel'))], [true, true, true], 'tasks/cancel signalled the group or removed the TMPDIR')
  assert.deepEqual(readJob(lostRunner.id), lostRunner, 'tasks/cancel settled a job whose runner died')
  const lostDone = (await tasks.tasksGet(lostRunner.id)).result
  assert.deepEqual([lostDone.status, lostDone.result.structuredContent.job.status, lostDone.result.structuredContent.job.error.kind], ['completed', 'unknown', 'RUNNER_LOST'])
  await lostGroupGone
  assert.equal(existsSync(lostRunner.tmpDir), false, 'the reconciling tasks/get left the TMPDIR')
  ok('task-cancel-dead-runner-marker-only')

  const updated = await tasks.tasksUpdate({ taskId: live.id, inputResponses: { anything: { action: 'accept' } }, extra: true })
  assert.deepEqual(updated.result, { resultType: 'complete' })
  assert.deepEqual(readJob(live.id), live, 'tasks/update changed the job')
  ok('tasks-update-ack')
  for (const job of [fresh, live, unmarkable]) jobs.settle(readJob(job.id), 'cancelled')

  // notifications/cancelled names requests, and a task's creating request has already been
  // answered, so naming it changes nothing.
  const notified = await createTask(tasks, { prompt: 'FLOW_FAKE_MODE=slow' })
  tasks.write({ method: 'notifications/cancelled', params: { requestId: notified.id, reason: 'smoke' } })
  const notifiedDone = (await tasks.settled(notified.result.taskId)).result
  assert.deepEqual([notifiedDone.status, notifiedDone.result.structuredContent.ok, existsSync(jobPath(notified.result.taskId, 'cancel'))], ['completed', true, false], JSON.stringify(notifiedDone))
  ok('notifications-cancelled-ignores-task')

  // A task-mode call cancelled before admission commits leaves nothing behind. The call and its
  // cancel arrive in one chunk, so the cancel is read before admission's first await returns.
  const callIds = () => readdirSync(calls).sort()
  const [jobsBeforeAbort, callsBeforeAbort] = [jobIds(), callIds()]
  const abortId = `abort-${randomUUID()}`
  const frame = (message) => `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`
  tasks.child.stdin.write(frame({ id: abortId, method: 'tools/call', params: { name: 'delegate_to_codex', arguments: startArgs(tasks, { prompt: 'FLOW_FAKE_MODE=happy' }), _meta: tasks.meta(true) } })
    + frame({ method: 'notifications/cancelled', params: { requestId: abortId, reason: 'smoke' } }))
  await sleep(2000)
  assert.equal((await tasks.request('ping')).result.resultType, 'complete')
  assert.deepEqual([jobIds(), callIds()], [jobsBeforeAbort, callsBeforeAbort], 'a call cancelled before admission committed left a job')
  assert.equal(tasks.transcript.some(({ dir, message }) => dir === 'server' && message.id === abortId), false, 'a cancelled request was answered')
  ok('abort-before-commit')

  // A cancel that lands after admission committed and before the answer is written: there is no
  // await in between, so a preload sends the cancel from inside the runner's spawn. The job gets the
  // cooperative marker, the request no answer, and the runner settles the job cancelled.
  const handoff = join(tmp, 'abort-handoff.mjs')
  writeFileSync(handoff, `import cp from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
const real = cp.spawn
let fired = false
cp.spawn = function (command, args, options) {
  if (!fired && Array.isArray(args) && args.includes('--job')) {
    fired = true
    process.stdin.emit('data', Buffer.from(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }) + '\\n'))
  }
  return real.call(this, command, args, options)
}
syncBuiltinESMExports()
`)
  const handedOff = await connect({ host: 'claude', cwd: repo, env: { CLAUDE_PROJECT_DIR: repo }, era: 'modern', entry: ['--import', pathToFileURL(handoff).href, MAIN] })
  const jobsBeforeHandoff = jobIds()
  handedOff.createTask('delegate_to_codex', startArgs(handedOff, { prompt: 'FLOW_FAKE_MODE=happy' })).catch(() => {})
  const [handoffJob] = await until(() => { const added = jobIds().filter((id) => !jobsBeforeHandoff.includes(id)); return added.length ? added : null })
  assert.ok(handoffJob, 'the call cancelled after admission admitted no job')
  assert.ok(await until(() => existsSync(jobPath(handoffJob, 'cancel'))), 'the call cancelled after admission left no cancel marker')
  assert.ok(await until(() => readJob(handoffJob).status === 'cancelled'), 'the job cancelled before handoff never settled')
  assert.equal(readJob(handoffJob).error.kind, 'CANCELLED')
  assert.equal((await handedOff.request('ping')).result.resultType, 'complete')
  assert.equal(handedOff.transcript.some(({ dir, message }) => dir === 'server' && message.id === 1), false, 'a request cancelled before its answer was answered')
  assert.deepEqual(jobIds().filter((id) => !jobsBeforeHandoff.includes(id)), [handoffJob])
  handedOff.close()
  ok('abort-before-handoff')

  // Once the task is handed over, cancelling its request reaches nothing, even while the job runs.
  const handedOver = await createTask(tasks, { prompt: 'FLOW_FAKE_MODE=slow' })
  assert.ok(await until(() => readJob(handedOver.result.taskId).status === 'running'), 'the handed-over task never ran')
  tasks.write({ method: 'notifications/cancelled', params: { requestId: handedOver.id, reason: 'smoke' } })
  const handedOverDone = (await tasks.settled(handedOver.result.taskId)).result
  assert.deepEqual([handedOverDone.status, handedOverDone.result.structuredContent.ok, existsSync(jobPath(handedOver.result.taskId, 'cancel'))], ['completed', true, false], JSON.stringify(handedOverDone))
  ok('abort-after-handoff')
  tasks.close()

  const expired = await claudeHost.call('delegation_result', { jobId: timed.job.id, waitSeconds: 60 })
  assert.equal(expired.job.status, 'failed')
  assert.equal(expired.job.error.kind, 'TIMEOUT')
  assert.deepEqual(asked(timed.job.id, 'turn/interrupt'), [{ threadId: THREAD, turnId: TURN }], 'the budget interrupts the Codex turn before the group is killed')
  ok('a job past its time budget is interrupted, stopped and fails TIMEOUT')
  const waitedOut = await stubborn
  stubbornHost.close()
  assert.deepEqual([waitedOut.ok, waitedOut.job.status, waitedOut.job.error?.kind], [false, 'failed', 'TIMEOUT'], JSON.stringify(waitedOut.job))
  ok('the default wait outlasts a stop that runs every timeout, so it returns the finished job')
  const cancelledOut = await stubbornCancel
  cancelHost.close()
  assert.deepEqual([cancelledOut.ok, cancelledOut.job.status, cancelledOut.job.error?.kind], [false, 'cancelled', 'CANCELLED'], JSON.stringify(cancelledOut.job))
  ok('a cancel waits out a stop that runs every timeout, so it returns the cancelled job')

  const bounded = await claudeHost.call('delegation_result', { jobId: unchecked.job.id, waitSeconds: 60 })
  assert.deepEqual([bounded.job.status, bounded.job.error?.kind, bounded.job.structured], ['failed', 'SCHEMA_OUTPUT', null])
  assert.match(bounded.job.error.message, /could not be checked against the requested schema within 10 seconds/)
  ok('an answer whose check branches exponentially fails SCHEMA_OUTPUT once the check is killed, and the job settles')
  // The steer the CLI replayed late was unknown when the call returned, not failed. It held stdin
  // open past the first result frame, ran as the next turn, and its entry became delivered.
  const slowSteer = await slowReplaySteer
  assert.deepEqual([slowSteer.ok, slowSteer.steer.status], [false, 'unknown'], JSON.stringify(slowSteer))
  assert.match(slowSteer.steer.error, /has not replayed the steer within 10s/)
  const slowDone = await codexHost.call('delegation_result', { jobId: slowReplay.job.id, waitSeconds: 60 })
  assert.deepEqual([slowDone.job.status, slowDone.job.output], ['succeeded', 'fake answer; steered: also give the total'], JSON.stringify(slowDone.job))
  assert.deepEqual(slowDone.job.steers.map(({ id, status, error }) => ({ id, status, error })), [{ id: slowSteer.steer.id, status: 'delivered', error: null }])
  assert.deepEqual(journal(slowReplay.job.id).filter((event) => event.type === 'flow.steer').map(({ delivered }) => delivered), [null, true])
  assert.equal(journal(slowReplay.job.id).filter((event) => event.type === 'result').length, 2)
  ok('a Claude steer with no replay after 10 seconds reads unknown rather than failed, keeps stdin open until a result follows its late replay, and its entry in steers becomes delivered')
  // The steer the CLI never replayed was unknown too. The first turn's success came before it, so
  // that result is not the job's answer: a cancel that stops the idle CLI, which acknowledges the
  // interrupt with no further result, is the outcome, and the steer's entry becomes failed.
  const droppedAck = await droppedSteer
  assert.deepEqual([droppedAck.ok, droppedAck.steer.status], [false, 'unknown'], JSON.stringify(droppedAck))
  assert.equal(journal(dropped.job.id).filter((event) => event.type === 'result').length, 1)
  const droppedDone = await codexHost.call('delegation_cancel', { jobId: dropped.job.id })
  assert.deepEqual([droppedDone.job.status, droppedDone.job.error?.kind, droppedDone.job.output], ['cancelled', 'CANCELLED', 'fake answer'], JSON.stringify(droppedDone.job))
  assert.deepEqual(droppedDone.job.steers.map(({ id, status, error }) => ({ id, status, error })),
    [{ id: droppedAck.steer.id, status: 'failed', error: 'Claude exited before it replayed the steer' }])
  assert.deepEqual(journal(dropped.job.id).filter((event) => event.type === 'flow.steer').map(({ delivered }) => delivered), [null, false])
  assert.equal(journal(dropped.job.id).filter((event) => event.type === 'result').length, 1, 'the interrupt of the idle CLI produced a result')
  ok('a result frame that precedes a steer the CLI never replayed is not a success, so a stop before the steer is answered stands')
  claudeHost.close()
  codexHost.close()

  // The Codex dispatcher resolves the installed cache by version and runs the server in-process.
  const codexHome = join(tmp, 'codex-home')
  mkdirSync(join(codexHome, 'plugins', 'cache', 'jakub', 'flow'), { recursive: true })
  symlinkSync(PLUGIN, join(codexHome, 'plugins', 'cache', 'jakub', 'flow', '9.9.9'))
  const dispatched = new Client({ host: 'codex', cwd: repo, env: { CODEX_HOME: codexHome }, entry: [join(PLUGIN, 'bin', 'flow-delegate'), '--flow-version', '9.9.9'] })
  await dispatched.init()
  assert.equal((await dispatched.request('tools/list', {})).result.tools[0].name, 'delegate_to_claude')
  dispatched.close()
  const missing = spawnSync(process.execPath, [join(PLUGIN, 'bin', 'flow-delegate'), '--flow-version', '9.9.8', 'mcp', '--host', 'codex'], { env: { ...ENV, CODEX_HOME: codexHome }, encoding: 'utf8' })
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /plugins\/cache\/jakub\/flow\/9\.9\.8\/delegate\/main\.mjs is missing/)
  ok('the dispatcher resolves $CODEX_HOME/plugins/cache/jakub/flow/<version>, and a missing version exits 1 naming the path')

  const install = () => spawnSync(process.execPath, [join(PLUGIN, 'scripts', 'install-delegate.mjs'), 'install'], { env: { ...ENV, HOME: home }, encoding: 'utf8' })
  const installed = join(home, '.local', 'bin', 'flow-delegate')
  assert.match(install().stderr, /installed/)
  assert.deepEqual(readFileSync(installed), readFileSync(join(PLUGIN, 'bin', 'flow-delegate')))
  assert.match(install().stderr, /up to date/)
  writeFileSync(installed, '#!/usr/bin/env node\n// flow-delegate-launcher-epoch: 1\nstale\n')
  assert.match(install().stderr, /updated/)
  assert.deepEqual(readFileSync(installed), readFileSync(join(PLUGIN, 'bin', 'flow-delegate')))
  for (const foreign of ['#!/bin/sh\nexec someone-elses-delegate "$@"\n', '#!/usr/bin/env node\n// not flow\n']) {
    writeFileSync(installed, foreign)
    const refused = install()
    assert.equal(refused.status, 1, refused.stderr)
    assert.match(refused.stderr, /refusing to replace .*not a flow dispatcher/)
    assert.equal(readFileSync(installed, 'utf8'), foreign)
  }
  rmSync(installed)
  mkdirSync(installed)
  assert.equal(install().status, 1)
  rmSync(installed, { recursive: true })
  // A symlink is someone's arrangement even when it dangles, or points at a flow dispatcher.
  for (const aim of [join(tmp, 'nowhere', 'flow-delegate'), join(PLUGIN, 'bin', 'flow-delegate')]) {
    symlinkSync(aim, installed)
    const refused = install()
    assert.equal(refused.status, 1, refused.stderr)
    assert.equal(lstatSync(installed).isSymbolicLink() && fs.readlinkSync(installed), aim, `the installer replaced a symlink to ${aim}`)
    rmSync(installed)
  }
  // A file that appears between the installer's check and its publish is not replaced: a preload
  // creates one the moment lstat reports the path absent.
  const racer = join(tmp, 'install-race.mjs')
  writeFileSync(racer, `import fs, { writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const real = fs.lstatSync
fs.lstatSync = (path, options) => {
  const found = real(path, options)
  if (path === process.env.RACE_TARGET && !found) writeFileSync(path, 'foreign\\n')
  return found
}
syncBuiltinESMExports()
`)
  const installRace = spawnSync(process.execPath, ['--import', pathToFileURL(racer).href, join(PLUGIN, 'scripts', 'install-delegate.mjs'), 'install'],
    { env: { ...ENV, HOME: home, RACE_TARGET: installed }, encoding: 'utf8' })
  assert.equal(installRace.status, 1, installRace.stderr)
  assert.equal(readFileSync(installed, 'utf8'), 'foreign\n', 'the installer replaced a file that appeared after its check')
  assert.deepEqual(readdirSync(dirname(installed)), ['flow-delegate'], 'the installer left its temporary file behind')
  rmSync(installed)
  ok('the installer copies the dispatcher when it is missing or a flow dispatcher that differs, leaves an identical copy alone, and refuses any other file, a symlink included, or one that appears after its check')
} finally {
  for (const path of strays) rmSync(path, { recursive: true, force: true })
  rmSync(tmp, { recursive: true, force: true })
}

console.log(`\nsmoke-delegate: ALL PASS (${checks} checks)`)
