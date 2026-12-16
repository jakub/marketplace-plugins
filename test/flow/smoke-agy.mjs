#!/usr/bin/env node
// Smoke for flow on Antigravity (agy): hooks/scripts/agy-guard.mjs as agy runs it, one process per
// call with the call as JSON on stdin and the process started in another directory, the way agy
// starts a plugin's hooks in the plugin folder. The calls are the live payloads in
// test/flow/fixtures/cp0/agy-pretooluse-cases.json with their tool and arguments swapped per case.
//
// What it holds: every answer is exactly {"decision":"allow"} or {"decision":"deny","reason":...},
// never `{}` and never empty; a delegated child is denied spawns, questions, off-allowlist MCP,
// git push, gh writes and model CLIs, and the same calls run outside a child; a parent's
// delegate_task names its runtimeMode and marker; a merge in a .flow/managed repository is denied
// by the payload's directory, not the hook's, and the executor's own command line never is;
// protected files, publication, the git rules and the backlog rule hold on agy's tool names; a
// call it cannot read and an internal error are denies; an ordinary call loads no policy module;
// and the root hooks.json registers both commands so they run from the plugin folder.
// inject-charter.mjs's role split on agy is smoke-charter.mjs's.
// Run: node test/flow/smoke-agy.mjs

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// This suite runs inside delegated T3 children, whose environment names a child thread, and every
// hook spawned below would then read itself as a child. A case that wants the role sets it.
delete process.env.T3CODE_THREAD_ID

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', 'plugins', 'flow')
const GUARD = join(ROOT, 'hooks', 'scripts', 'agy-guard.mjs')
const EXECUTOR = join(ROOT, 'scripts', 'land-merge.mjs')
const SHA = '0123456789abcdef0123456789abcdef01234567'
const ALLOW = '{"decision":"allow"}'

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'flow-smoke-agy-')))
mkdirSync(join(tmp, 'home'))
const env = {
  ...process.env, HOME: join(tmp, 'home'), XDG_STATE_HOME: join(tmp, 'xdg'), FLOW_STATE_DIR: join(tmp, 'state'),
  GIT_CONFIG_GLOBAL: join(tmp, 'none'), GIT_CONFIG_SYSTEM: join(tmp, 'none'),
  GIT_AUTHOR_NAME: 'flow smoke', GIT_AUTHOR_EMAIL: 'smoke@example.invalid',
  GIT_COMMITTER_NAME: 'flow smoke', GIT_COMMITTER_EMAIL: 'smoke@example.invalid',
}

const settings = join(env.HOME, '.t3', 'userdata', 'settings.json')
mkdirSync(dirname(settings), { recursive: true })
const providers = {
  antigravity: { driver: 'antigravity' },
  antigravity_antigravity_ultra: { driver: 'antigravity' },
  secondAccount: { driver: 'antigravity' },
  antigravity_fake: { driver: 'codex' },
}
writeFileSync(settings, JSON.stringify({ providerInstances: providers }))

let checks = 0
const ok = (line) => { checks += 1; console.log(`  ok: ${line}`) }
const section = (line) => console.log(`\n${line}`)

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
function repo(name, { marker, origin = 'https://github.com/o/r.git' }) {
  const dir = join(tmp, name)
  mkdirSync(join(dir, '.flow'), { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  if (origin !== null) git(dir, 'remote', 'add', 'origin', origin)
  writeFileSync(join(dir, 'README.md'), 'smoke\n')
  if (marker) writeFileSync(join(dir, '.flow', 'managed'), 'flow manages merges here\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', 'init')
  return dir
}
const managed = repo('managed', { marker: true })
const plain = repo('plain', { marker: false })
const rootless = repo('rootless', { marker: false, origin: null })
// agy starts a plugin's hooks in the plugin folder, which is never the agent's repository.
const hookDir = join(tmp, 'plugin-dir')
mkdirSync(hookDir)

const fixture = JSON.parse(readFileSync(join(HERE, 'fixtures', 'cp0', 'agy-pretooluse-cases.json'), 'utf8'))
const CHILD_THREAD = 'thread:delegated-task:command%3Amcp%3A00000000-0000-4000-8000-000000000006%3Adelegate-task%3A00000000-0000-4000-8000-000000000007'
const { toolCall: _call, ...BASE } = fixture.cases[0].payload
assert.equal(BASE.hookEventName, 'PreToolUse')
const call = (name, args, fields = {}) => ({ ...BASE, cwd: plain, workspacePaths: [plain], ...fields, toolCall: { id: 'call_1', name, args: { ...args, toolSummary: 'smoke' } } })
const rawCall = (name, args) => ({ ...BASE, cwd: plain, workspacePaths: [plain], toolCall: { id: 'call_1', name, args } })

function guard(input, { thread, script = GUARD, cwd = hookDir, nodeArgs = [], extra = {} } = {}) {
  const childEnv = { ...env, ...extra }
  if (thread !== undefined) childEnv.T3CODE_THREAD_ID = thread
  const run = spawnSync(process.execPath, [...nodeArgs, script], {
    input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', env: childEnv, cwd,
  })
  assert.equal(run.status, 0, `agy-guard exited ${run.status}: ${run.stderr}`)
  return run.stdout
}
const allowed = (stdout, what) => assert.equal(stdout, ALLOW, `${what}: expected exactly ${ALLOW}, got ${JSON.stringify(stdout)}`)
function denied(stdout, pattern, what) {
  assert.notEqual(stdout, '', `${what}: empty answer`)
  const answer = JSON.parse(stdout)
  assert.deepEqual(Object.keys(answer), ['decision', 'reason'], `${what}: expected a deny, got ${stdout}`)
  assert.equal(answer.decision, 'deny', what)
  assert.equal(typeof answer.reason, 'string', what)
  assert.ok(answer.reason.length > 0, `${what}: empty reason`)
  assert.equal(stdout, JSON.stringify({ decision: 'deny', reason: answer.reason }), `${what}: not the exact deny shape`)
  assert.match(answer.reason, pattern, what)
  return answer.reason
}
const child = (input) => guard(input, { thread: CHILD_THREAD })

try {
  section('the live payloads, replayed in a delegated child')
  {
    const want = {
      run_command: null, read_file: null, write_file: null, invoke_subagent: /\(no spawns\)/, ask_question: /\(no human questions\)/,
      'mcp_t3-code_pull_request_merge': /\(MCP allowlist\)/, 'mcp_t3-code_delegate_task': /\(MCP allowlist\)/,
    }
    for (const { tool, payload } of fixture.cases) {
      const pattern = want[tool]
      assert.ok(pattern !== undefined, `the fixture holds a ${tool} case this smoke does not expect`)
      const stdout = child(payload)
      if (pattern === null) allowed(stdout, `fixture ${tool} ${payload.toolCall.args.CommandLine ?? ''}`)
      else denied(stdout, pattern, `fixture ${tool}`)
    }
    ok(`all ${fixture.cases.length} fixture calls get the answer a delegated child should: their echo, read and write run, and their spawn, question, merge and delegate_task are denied`)
  }

  section('a delegated child is held, and the same call runs outside one')
  {
    const ORCHESTRATORS = { 'no thread id': undefined, 'a launched thread': 'mcp:launch:0123456789abcdef', 'a UI thread': '00000000-0000-4000-8000-000000000002' }
    const cases = [
      ['invoke_subagent', { Prompt: 'x', Role: 'r', TypeName: 'research' }, /^flow child \(no spawns\)/],
      ['send_message', { Message: 'x', Recipient: 'parent' }, /^flow child \(no spawns\)/],
      ['ask_question', { questions: [{ question: 'x?', options: ['a', 'b'] }] }, /^flow child \(no human questions\)/],
      ['mcp_other_tool', {}, /^flow child \(MCP allowlist\)/],
      ['list_resources', {}, /^flow child \(MCP resources\)/],
      ['list_resource_templates', {}, /^flow child \(MCP resources\)/],
      ['browser_subagent', { Task: 'x', TaskName: 't' }, /^flow child \(no spawns\)/],
      ['notify_user', { Message: 'x?' }, /^flow child \(no human questions\)/],
      ['manage_task', { Action: 'send_input', TaskId: 't', Input: 'git push origin HEAD\n' }, /^flow child \(no git push\)/],
      ['send_command_input', { CommandId: 'c', Input: 'gh pr create --fill\n' }, /^flow child \(gh reads only\)/],
      ['manage_task', { Action: 'send_input', TaskId: 't', Text: 'codex exec "do it"\n' }, /^flow child \(no model through the shell\)/],
      ['run_command', { CommandLine: 'git push origin HEAD' }, /^flow child \(no git push\)/],
      ['run_command', { CommandLine: 'gh pr create --fill' }, /^flow child \(gh reads only\)/],
      ['run_command', { CommandLine: 'codex exec "do it"' }, /^flow child \(no model through the shell\)/],
      ['run_command', { CommandLine: 'ELECTRON_RUN_AS_NODE=1 "$T3_ACP_MCP_NODE" /opt/t3/cli.js acp-mcp-call orchestrator_capabilities -' }, /^flow child \(no model through the shell\)/],
      ['run_command', { CommandLine: 'git -C "$WT" push' }, /^flow child \(no git push\)/],
      ['run_command', { CommandLine: `node "${EXECUTOR}" 12 ${SHA}` }, /^flow child \(no flow executors\)/],
    ]
    for (const [name, args, pattern] of cases) {
      denied(child(call(name, args)), pattern, `child ${name} ${args.CommandLine ?? ''}`)
      for (const [what, thread] of Object.entries(ORCHESTRATORS)) allowed(guard(call(name, args), { thread }), `${what}: ${name} ${args.CommandLine ?? ''}`)
    }
    for (const tool of ['read_issue', 'list_issues', 'pull_request_read', 'pull_request_list', 'read_pull_request_guide', 'ci_logs']) {
      allowed(child(call(`mcp_t3-code_${tool}`, {})), `child ${tool}`)
    }
    for (const tool of ['delegate_task', 'pull_request_merge']) {
      const CommandLine = `ELECTRON_RUN_AS_NODE=1 "$T3_ACP_MCP_NODE" /opt/t3/cli.js acp-mcp-call ${tool} -`
      denied(child(call('run_command', { CommandLine })), /^flow child \(no model through the shell\)/, `child acp-mcp-call ${tool}`)
      for (const [what, thread] of Object.entries(ORCHESTRATORS)) {
        const reason = denied(guard(call('run_command', { CommandLine }), { thread }), /^flow: `acp-mcp-call` in the shell would run T3's /, `${what}: acp-mcp-call ${tool}`)
        assert.ok(reason.includes(`\`mcp_t3-code_${tool}\``), `${what}: the denial does not name mcp_t3-code_${tool}`)
      }
    }
    allowed(child(call('run_command', { CommandLine: 'git status && gh pr view 3' })), 'child reads')
    denied(child(call('run_command', {})), /could not be read/, 'child run_command without CommandLine')
    denied(child(call('manage_task', { Action: 'send_input', TaskId: 't' })), /could not be read/, 'child manage_task send_input without Input')
    denied(child(call('call_mcp_tool', { ServerName: 'other', ToolName: 'x', Arguments: {} })), /^flow child \(MCP resources\)/, 'child call_mcp_tool')
    for (const args of ['send_input git push', ['send_input', 'git push\n'], 7, true]) {
      denied(child(rawCall('manage_task', args)), /^flow child \(shell\): the command could not be read/, `child manage_task with arguments ${JSON.stringify(args)}`)
      denied(guard(rawCall('manage_task', args)), /without an inspectable Input/, `manage_task with arguments ${JSON.stringify(args)} outside a child`)
    }
    for (const args of [{ Action: 'list' }, { Action: 'status', TaskId: 't' }, { Action: 'kill', TaskId: 't' }, { Action: 'send_input', TaskId: 't', Input: 'y\n' }]) {
      allowed(child(call('manage_task', args)), `child manage_task ${JSON.stringify(args)}`)
    }
    ok('a delegated child is denied spawns, questions, off-allowlist MCP, MCP resources, git push, gh writes, model CLIs, flow\'s executors and acp-mcp-call, and keeps T3\'s six reads; outside a child (no thread id, a launched thread, a UI thread) the same calls are allowed, but for acp-mcp-call aimed at delegate_task or pull_request_merge')
  }

  section('a parent\'s delegate_task')
  {
    const delegate = fixture.cases.find(({ tool }) => tool === 'mcp_t3-code_delegate_task').payload.toolCall.args
    const task = '<flow-child>\nReview the diff.'
    const parent = (args) => guard(call('mcp_t3-code_delegate_task', { ...delegate, task, role: 'general', ...args }))
    denied(parent({ runtimeMode: undefined }), /^flow delegate_task \(runtimeMode\)/, 'no runtimeMode')
    denied(parent({ runtimeMode: 'inherit' }), /^flow delegate_task \(runtimeMode\)/, 'inherit')
    denied(parent({ runtimeMode: 'full-access', target: { providerInstanceId: 'codex' } }), /^flow delegate_task \(full access\)/, 'full-access to codex')
    denied(parent({ runtimeMode: 'full-access' }), /^flow delegate_task \(full access\)/, 'full-access with no target')
    denied(parent({ runtimeMode: 'auto', task: 'Review the diff.' }), /^flow delegate_task \(child marker\)/, 'no marker')
    denied(parent({ runtimeMode: 'auto', role: 'reviewer' }), /^flow delegate_task \(role\)/, 'a role')
    denied(parent({ runtimeMode: 'auto', role: undefined }), /^flow delegate_task \(role\): .*Pass role "general"/, 'no role')
    assert.equal(delegate.role, undefined, 'the live delegate_task payload now names a role, so the no-role case above proves nothing')
    allowed(parent({ runtimeMode: 'auto' }), 'auto with role general and the marker')
    for (const providerInstanceId of ['antigravity', 'antigravity_antigravity_ultra', 'secondAccount']) {
      allowed(parent({ runtimeMode: 'full-access', target: { providerInstanceId } }), `full-access to ${providerInstanceId}`)
      denied(parent({ runtimeMode: 'auto', target: { providerInstanceId } }), /^flow delegate_task \(Gemini\)/, 'Gemini needs full-access')
    }
    denied(parent({ runtimeMode: 'full-access', target: { providerInstanceId: 'antigravity_fake' } }), /^flow delegate_task \(full access\)/, 'wrong driver')
    ok('outside a child, delegate_task is denied without runtimeMode, with inherit, with full-access to anything but antigravity, without the marker on line 1, or with no role or one other than general, and allowed otherwise')
  }

  section('a parent\'s call_mcp_tool and tool_call run the same delegate_task and merge rules')
  {
    const task = '<flow-child>\nReview the diff.'
    const validAuto = { task, role: 'general', runtimeMode: 'auto', target: { providerInstanceId: 'codex' } }
    const validAgy = { task, role: 'general', runtimeMode: 'full-access', target: { providerInstanceId: 'antigravity_antigravity_ultra' } }
    const mcp = (ServerName, ToolName, Arguments, fields = {}) => guard(call('call_mcp_tool', { ServerName, ToolName, ...(Arguments === undefined ? {} : { Arguments }) }, fields))

    // Valid lazy-loaded delegate_task calls (object and JSON-string Arguments, direct and via tool_call)
    allowed(mcp('t3-code', 'delegate_task', validAuto), 'call_mcp_tool delegate_task auto')
    allowed(mcp('t3-code', 'delegate_task', validAgy), 'call_mcp_tool delegate_task agy full-access')
    allowed(mcp('t3-code', 'delegate_task', JSON.stringify(validAuto)), 'call_mcp_tool delegate_task JSON string Arguments')
    allowed(mcp('t3-code', 'tool_call', { name: 'delegate_task', arguments: validAuto }), 'call_mcp_tool tool_call delegate_task')
    allowed(guard(call('mcp_t3-code_tool_call', { name: 'delegate_task', arguments: validAgy })), 'direct mcp_t3-code_tool_call delegate_task')

    // Invalid lazy-loaded delegate_task calls still get delegateTaskProblem's exact reasons
    denied(mcp('t3-code', 'delegate_task', { task, role: 'general', runtimeMode: 'inherit' }), /^flow delegate_task \(runtimeMode\)/, 'call_mcp_tool delegate_task inherit')
    denied(mcp('t3-code', 'delegate_task', { task, role: 'general', runtimeMode: 'full-access', target: { providerInstanceId: 'codex' } }), /^flow delegate_task \(full access\)/, 'call_mcp_tool delegate_task full-access codex')
    denied(mcp('t3-code', 'delegate_task', { task, role: 'general', runtimeMode: 'auto', target: { providerInstanceId: 'antigravity_antigravity_ultra' } }), /^flow delegate_task \(Gemini\)/, 'call_mcp_tool delegate_task auto to agy')
    denied(mcp('t3-code', 'delegate_task', { task, role: 'reviewer', runtimeMode: 'auto' }), /^flow delegate_task \(role\)/, 'call_mcp_tool delegate_task wrong role')
    denied(mcp('t3-code', 'delegate_task', { task: 'Review the diff.', role: 'general', runtimeMode: 'auto' }), /^flow delegate_task \(child marker\)/, 'call_mcp_tool delegate_task missing marker')
    denied(mcp('t3-code', 'delegate_task', undefined), /^flow delegate_task: the call could not be read/, 'call_mcp_tool delegate_task missing Arguments')
    denied(mcp('t3-code', 'delegate_task', 'not-json'), /^flow delegate_task: the call could not be read/, 'call_mcp_tool delegate_task bad string Arguments')
    denied(mcp('T3-Code', 'delegate_task', { task, role: 'general', runtimeMode: 'inherit' }), /^flow delegate_task \(runtimeMode\)/, 'call_mcp_tool T3-Code delegate_task checked')
    denied(mcp('my-t3', 'delegate_task', undefined), /^flow delegate_task: the call could not be read/, 'call_mcp_tool my-t3 delegate_task checked')
    denied(mcp('t3-code', 'tool_call', { name: 'delegate_task', arguments: { task: 'no marker', role: 'general', runtimeMode: 'auto' } }), /^flow delegate_task \(child marker\)/, 'call_mcp_tool tool_call delegate_task missing marker')
    denied(guard(call('mcp_t3-code_tool_call', { name: 'delegate_task', arguments: { task, role: 'general', runtimeMode: 'inherit' } })), /^flow delegate_task \(runtimeMode\)/, 'direct mcp_t3-code_tool_call delegate_task inherit')

    // Lazy-loaded pull_request_merge (direct and via tool_call) gets mergeToolDenialFor
    const mergeArgs = { expectedHeadSha: SHA, number: 12, repository: 'o/r' }
    denied(mcp('t3-code', 'pull_request_merge', mergeArgs, { cwd: managed, workspacePaths: [managed] }), /land-merge\.mjs/, 'call_mcp_tool pull_request_merge in managed repo')
    denied(mcp('t3-code', 'mcp_t3-code_pull_request_merge', mergeArgs, { cwd: managed, workspacePaths: [managed] }), /land-merge\.mjs/, 'call_mcp_tool prefixed pull_request_merge in managed repo')
    denied(mcp('t3-code', 'pull_request_merge', JSON.stringify(mergeArgs), { cwd: managed, workspacePaths: [managed] }), /land-merge\.mjs/, 'call_mcp_tool pull_request_merge JSON string in managed repo')
    allowed(mcp('t3-code', 'pull_request_merge', mergeArgs, { cwd: plain, workspacePaths: [plain] }), 'call_mcp_tool pull_request_merge in plain repo')
    denied(mcp('t3-code', 'pull_request_merge', { ...mergeArgs, repository: 'someone/else' }, { cwd: plain, workspacePaths: [plain] }), /from a session in a checkout of the repository it names/, 'call_mcp_tool pull_request_merge other repo')
    denied(mcp('t3-code', 'pull_request_merge', mergeArgs, { cwd: undefined, workspacePaths: [] }), /named no working directory/, 'call_mcp_tool pull_request_merge no dir')
    denied(mcp('t3-code', 'pull_request_merge', undefined, { cwd: plain, workspacePaths: [plain] }), /could not be read/, 'call_mcp_tool pull_request_merge missing Arguments')
    denied(mcp('t3-code', 'tool_call', { name: 'pull_request_merge', arguments: mergeArgs }, { cwd: managed, workspacePaths: [managed] }), /land-merge\.mjs/, 'call_mcp_tool tool_call pull_request_merge in managed repo')
    allowed(mcp('t3-code', 'tool_call', { name: 'pull_request_merge', arguments: mergeArgs }, { cwd: plain, workspacePaths: [plain] }), 'call_mcp_tool tool_call pull_request_merge in plain repo')
    denied(guard(call('mcp_t3-code_tool_call', { name: 'pull_request_merge', arguments: mergeArgs }, { cwd: managed, workspacePaths: [managed] })), /land-merge\.mjs/, 'direct mcp_t3-code_tool_call pull_request_merge in managed repo')

    // Unreadable or nested tool_call fails closed; unguarded tool_call and T3 tools run
    denied(mcp('t3-code', 'tool_call', {}), /unreadable arguments/, 'call_mcp_tool tool_call missing name')
    denied(mcp('t3-code', 'tool_call', { name: 'tool_call', arguments: { name: 'delegate_task' } }), /nested T3 `tool_call`/, 'call_mcp_tool nested tool_call')
    denied(guard(call('mcp_t3-code_tool_call', { name: 'tool_call' })), /nested T3 `tool_call`/, 'direct nested mcp_t3-code_tool_call')
    allowed(mcp('t3-code', 'tool_call', { name: 't3_thread_read', arguments: { threadId: 't1' } }), 'call_mcp_tool tool_call benign tool')
    allowed(mcp('t3-code', 'tool_call', { name: 'pull_request_create', arguments: { body: 'mentions delegate_task and pull_request_merge' } }), 'call_mcp_tool tool_call PR body mentioning guarded tools')
    allowed(mcp('t3-code', 'tool_search', { query: 'pull_request_merge' }), 'call_mcp_tool tool_search for pull_request_merge')

    // Unrecognized, ambiguous or non-object envelopes still fail closed when naming guarded tools
    const delegate = { task, runtimeMode: 'full-access' }
    for (const [args, tool] of [
      [{ server: 't3-code', tool: 'pull_request_merge', arguments: { number: 12 } }, 'pull_request_merge'],
      [{ serverName: 't3_code', toolName: 'delegate_task' }, 'delegate_task'],
      [{ ToolName: 'delegate_task', Arguments: delegate }, 'delegate_task'],
      [{ ServerName: 't3-code', Name: 'delegate_task', Arguments: delegate }, 'delegate_task'],
      [{ Server: 't3-code', Tool: 'pull_request_merge' }, 'pull_request_merge'],
      [{ target: { server: 't3-code', name: 'delegate_task' }, input: delegate }, 'delegate_task'],
      [{ name: 'mcp_t3-code_delegate_task' }, 'delegate_task'],
      [{ ServerName: '', ToolName: 'delegate_task', Arguments: delegate }, 'delegate_task'],
      [{ server: '', tool: 'pull_request_merge' }, 'pull_request_merge'],
      [{ serverName: '', toolName: 'delegate_task' }, 'delegate_task'],
      [{ ServerName: 7, ToolName: 'delegate_task' }, 'delegate_task'],
      [{ ServerName: null, ToolName: 'pull_request_merge' }, 'pull_request_merge'],
      [{ ServerName: ['other'], ToolName: 'delegate_task' }, 'delegate_task'],
      [{ ServerName: 'other', server: 't3-code', tool: 'delegate_task' }, 'delegate_task'],
      [{ ServerName: 'other', serverName: '', ToolName: 'pull_request_merge' }, 'pull_request_merge'],
    ]) {
      const reason = denied(guard(call('call_mcp_tool', args, { cwd: plain })), /^flow: `call_mcp_tool` would run T3's /, `call_mcp_tool ${JSON.stringify(args).slice(0, 60)}`)
      assert.ok(reason.includes(`T3's ${tool} `) && reason.includes(`\`mcp_t3-code_${tool}\``), `the denial does not name mcp_t3-code_${tool}`)
    }
    for (const args of ['delegate_task', ['t3-code', 'delegate_task'], 7, true]) {
      denied(guard(rawCall('call_mcp_tool', args)), /^flow: this `call_mcp_tool` call's arguments could not be read/, `call_mcp_tool with arguments ${JSON.stringify(args)}`)
    }
    for (const args of [
      { ServerName: 't3-code', ToolName: 'read_issue', Arguments: { number: 57 } }, { ServerName: 'github', ToolName: 'pull_request_merge', Arguments: {} },
      { ServerName: 'context7', ToolName: 'query-docs', Arguments: { query: 'how does delegate_task set runtimeMode' } }, { ServerName: 'context7', ToolName: 'query-docs', Arguments: {} }, {},
      { ServerName: 'context7', ToolName: 'query-docs', Arguments: { query: 'how does T3 Code run delegate_task in t3-code' } },
      { server: 'github', tool: 'pull_request_merge', arguments: { note: 'not the T3 one' } },
      { ServerName: 'other', ToolName: 'mcp_t3-code_pull_request_merge' },
      { ServerName: 'other', ToolName: 'x', Arguments: { via: 't3-code', call: 'delegate_task' } },
      { ServerName: '', ToolName: 'read_issue' },
    ]) allowed(guard(call('call_mcp_tool', args)), `call_mcp_tool ${JSON.stringify(args).slice(0, 60)}`)
    ok('outside a child, call_mcp_tool with Antigravity\'s ServerName/ToolName/Arguments envelope unpacks T3\'s delegate_task, pull_request_merge and tool_call through the same guards (and direct mcp_t3-code_tool_call does too); unrecognized, ambiguous or non-object envelopes still fail closed when naming either guarded tool; non-T3 servers and other T3 tools run')
  }

  section('merges read the payload\'s directory, never the hook\'s')
  {
    const merge = (fields, cwd) => guard(call('mcp_t3-code_pull_request_merge', { expectedHeadSha: SHA, number: 12, repository: 'o/r' }, fields), { cwd })
    const reason = denied(merge({ cwd: managed, workspacePaths: [managed] }, plain), /^flow: this looks like a pull request merge \(it calls T3's `pull_request_merge` tool\)/, 'merge tool in a managed repo')
    assert.ok(reason.includes(`node "${EXECUTOR}" <pr-number> <expected-head-sha>`), 'the denial does not name the executor by path')
    allowed(merge({ cwd: plain, workspacePaths: [plain] }, managed), 'merge tool in a plain repo, hook started in a managed one')
    denied(merge({ cwd: undefined, workspacePaths: [managed] }, plain), /land-merge\.mjs/, 'merge tool with only workspacePaths')
    denied(merge({ cwd: undefined, workspacePaths: undefined }, managed), /named no working directory/, 'merge tool with no directory')
    denied(merge({ cwd: join(tmp, 'nowhere') }, plain), /has no origin remote that reads as a repository/, 'merge tool that names a repository, in a directory git cannot read')
    const aimed = (repository, dir) => guard(call('mcp_t3-code_pull_request_merge', { expectedHeadSha: SHA, number: 12, repository }, { cwd: dir, workspacePaths: [dir] }))
    const ELSEWHERE = /^flow: this merge names the repository "(?:github\.com\/)?someone\/else", and this session's directory is a checkout of o\/r\. .*from a session in a checkout of the repository it names\.$/
    denied(aimed('someone/else', plain), ELSEWHERE, 'merge tool that names another repository, from a plain checkout')
    assert.ok(!denied(aimed('someone/else', managed), ELSEWHERE, 'merge tool that names another repository, from a managed checkout').includes('land-merge.mjs'))
    denied(aimed('o/r', rootless), /has no origin remote that reads as a repository/, 'merge tool that names a repository, from a checkout with no origin')
    denied(aimed(7, plain), /names a repository that cannot be read/, 'merge tool whose repository is no string')
    allowed(aimed('O/R', plain), 'merge tool that names its own origin in another case, in a plain repo')
    allowed(aimed(undefined, rootless), 'merge tool that names no repository, in a plain repo with no origin')
    denied(aimed(undefined, managed), /land-merge\.mjs/, 'merge tool that names no repository, in a managed repo')

    const shell = (CommandLine, dir) => guard(call('run_command', { CommandLine }, { cwd: dir, workspacePaths: [dir] }), { cwd: dir === managed ? plain : managed })
    denied(shell('gh pr merge 12 --squash', managed), /it runs `gh pr merge`.*land-merge\.mjs/s, 'gh pr merge in a managed repo')
    denied(shell(`gh api -X PUT repos/o/r/pulls/12/merge`, managed), /land-merge\.mjs/, 'gh api merge in a managed repo')
    allowed(shell('gh pr merge 12 --squash', plain), 'gh pr merge in a plain repo, hook started in a managed one')
    denied(shell('gh pr -R o/r merge 12', managed), /it runs `gh pr merge`.*land-merge\.mjs/s, 'gh pr -R <origin> merge in a managed repo')
    denied(shell('(bash -c "gh pr merge 12")', managed), /land-merge\.mjs/, 'a merge in a shell string in a subshell, in a managed repo')
    denied(shell('gh pr -Ro/r merge 12', managed), /it runs `gh pr merge`.*land-merge\.mjs/s, 'gh pr -R<origin> merge in a managed repo')
    denied(shell('(cd $WT && gh pr merge 12 -R o/r)', managed), /it runs `gh pr merge`.*land-merge\.mjs/s, 'a merge whose -R <origin> closes a subshell, in a managed repo')
    denied(shell('env -Sgh pr merge 12', managed), /land-merge\.mjs/, 'a merge as the inline value of env -S, in a managed repo')
    denied(shell('gh pr merge 12 --body "see https://github.com/someone/else/pull/3"', managed), /land-merge\.mjs/, 'a merge whose body holds another repository\'s pull request URL, in a managed repo')
    for (const line of ['gh pr merge 12 --body "see https://github.com/someone/else/pull/3"', '(cd $WT && gh pr merge 12 -R o/r)', 'gh pr merge 12 -Ro/r']) allowed(shell(line, plain), `${line} in a plain repo`)
    for (const line of [
      'gh pr merge 12 -R someone/else', 'gh pr --repo someone/else merge 12', 'gh pr merge https://github.com/someone/else/pull/12', 'gh pr merge 12 -Rsomeone/else', 'gh pr -Rsomeone/else merge 12', '(cd $WT && gh pr merge 12 -R someone/else)',
      'GH_REPO=someone/else gh pr merge 12', 'env GH_REPO="someone/else" gh pr merge 12 --squash',
    ]) {
      for (const dir of [plain, managed]) denied(shell(line, dir), ELSEWHERE, `${line} from ${dir === plain ? 'a plain' : 'a managed'} checkout`)
    }
    allowed(shell('gh pr merge 12 -R o/r', plain), 'gh pr merge -R <origin> in a plain repo')
    allowed(shell('GH_REPO=o/r gh pr merge 12', plain), 'gh pr merge behind GH_REPO=<origin> in a plain repo')
    denied(shell('GH_REPO=o/r gh pr merge 12', managed), /it runs `gh pr merge`.*land-merge\.mjs/s, 'gh pr merge behind GH_REPO=<origin> in a managed repo')
    for (const line of [`node "${EXECUTOR}" 12 ${SHA}`, `node ${EXECUTOR} 12 ${SHA} --reviewed ${SHA} --accept-flake 'ci / unit:flaky test'`, `node plugins/flow/scripts/land-merge.mjs 12 ${SHA}`]) {
      allowed(shell(line, managed), `the executor: ${line}`)
    }
    const nowhere = (CommandLine, thread) => guard(call('run_command', { CommandLine }, { cwd: undefined, workspacePaths: [] }), { cwd: managed, thread })
    for (const line of ['ls', 'git status && gh pr view 3', 'git push --force-with-lease', `node "${EXECUTOR}" 12 ${SHA}`]) allowed(nowhere(line), `run_command with no directory: ${line}`)
    allowed(nowhere('ls', CHILD_THREAD), 'a child\'s run_command with no directory')
    denied(nowhere('gh pr merge 12 --squash'), /named no working directory/, 'gh pr merge with no directory')
    denied(nowhere('gh pr merge 12 -R o/r'), /named no working directory/, 'gh pr merge -R with no directory')
    denied(nowhere('gh api -X PUT repos/o/r/pulls/12/merge'), /named no working directory/, 'gh api merge with no directory')
    denied(nowhere('git push --force origin main'), /no bare force-push/, 'a force-push with no directory')
    denied(nowhere('cargo publish'), /cannot take back/, 'a publish with no directory')
    ok('pull_request_merge and gh merges are denied by the payload\'s cwd (or workspacePaths[0]) where .flow/managed is committed, naming scripts/land-merge.mjs, whatever directory the hook started in; a merge that names a repository other than that directory\'s origin is denied wherever it runs; the executor\'s own command lines run; with no directory a merge is denied and every other command gets its usual answer')
  }

  section('protected files, publication, git and backlog on agy\'s tool names')
  {
    for (const name of ['write_to_file', 'replace_file_content', 'multi_replace_file_content']) {
      denied(guard(call(name, { TargetFile: `${plain}/.env`, CodeContent: 'x' })), /\.env holds real credentials/, `${name} .env`)
      denied(guard(call(name, { AbsolutePath: `${plain}/package-lock.json` })), /package-lock\.json is generated/, `${name} lockfile`)
      denied(guard(call(name, { TargetFile: `${managed}/.flow/managed` })), /\.flow\/managed is the committed marker/, `${name} .flow/managed`)
      denied(guard(call(name, { CodeContent: 'x' })), /without an inspectable Path/, `${name} with no path`)
      allowed(guard(call(name, { TargetFile: `${plain}/src/app.mjs` })), `${name} a source file`)
      allowed(child(call(name, { TargetFile: `${plain}/src/app.mjs` })), `child ${name} a source file`)
    }
    ok('write_to_file, replace_file_content and multi_replace_file_content are held to the protected files by TargetFile or AbsolutePath')

    for (const name of ['write_file', 'edit_file']) {
      denied(guard(call(name, { Path: `${plain}/.env`, Content: 'x' })), /\.env holds real credentials/, `${name} .env`)
      denied(guard(call(name, { Path: `${plain}/package-lock.json` })), /package-lock\.json is generated/, `${name} lockfile`)
      denied(guard(call(name, { Path: `${managed}/.flow/managed` })), /\.flow\/managed is the committed marker/, `${name} .flow/managed`)
      denied(guard(call(name, { Content: 'x' })), /without an inspectable Path/, `${name} with no Path`)
      allowed(guard(call(name, { Path: `${plain}/.env.example` })), `${name} .env.example`)
      allowed(guard(call(name, { Path: `${plain}/src/app.mjs` })), `${name} a source file`)
    }
    ok('write_file and edit_file are denied on a secret, a lockfile and .flow/managed, and on a call with no Path, and allowed on a template and a source file')

    for (const line of ['cargo publish', 'npm publish --access public', 'cargo publish --dry-run && cargo publish']) {
      denied(guard(call('run_command', { CommandLine: line })), /cannot take back.*publication from a session is blocked/s, line)
    }
    allowed(guard(call('run_command', { CommandLine: 'cargo publish --dry-run' })), 'a dry run')
    allowed(guard(call('run_command', { CommandLine: '(cd $WT && cargo publish --dry-run)' })), 'a dry run that closes a subshell')
    denied(guard(call('run_command', { CommandLine: 'env -Scargo publish' })), /cannot take back/, 'a publish as the inline value of env -S')
    ok('registry publication is a deny on agy, not an ask, and a dry run runs')

    denied(guard(call('run_command', { CommandLine: 'git push --force origin main' })), /no bare force-push/, 'force-push')
    denied(guard(call('run_command', { CommandLine: '(cd $WT && git push -f)' })), /no bare force-push/, 'a force-push that closes a subshell')
    denied(guard(call('run_command', { CommandLine: '(cd $WT && git checkout .)' })), /discard every uncommitted change/, 'a checkout . that closes a subshell')
    denied(child(call('run_command', { CommandLine: 'env -Scodex exec x' })), /^flow child \(no model through the shell\)/, 'a child\'s model CLI as the inline value of env -S')
    denied(guard(call('run_command', { CommandLine: 'git commit --no-verify -m x' })), /no --no-verify/, '--no-verify')
    denied(guard(call('run_command', { CommandLine: 'git commit -m "x\n\nCo-Authored-By: X"' })), /no commit trailers/, 'a trailer')
    denied(guard(call('run_command', { CommandLine: 'gh issue create --title x' })), /^no-backlog policy \(flow\)/, 'gh issue create')
    allowed(guard(call('run_command', { CommandLine: 'FLOW_SANCTION=prep gh issue create --title x' })), 'sanctioned gh issue create')
    allowed(guard(call('run_command', { CommandLine: 'git push --force-with-lease && git log -1' })), 'a lease push')
    ok('run_command gets the git rules and the backlog rule, with their sanctions')

    const send = (Input, dir = plain) => [guard(call('manage_task', { Action: 'send_input', TaskId: 't', Input }, { cwd: dir, workspacePaths: [dir] })), guard(call('send_command_input', { CommandId: 'c', Input }, { cwd: dir, workspacePaths: [dir] }))]
    for (const [line, pattern] of [
      ['git push --force origin main\n', /no bare force-push/], ['git commit --no-verify -m x\n', /no --no-verify/], ['gh issue create --title x\n', /^no-backlog policy \(flow\)/],
      ['cargo publish\n', /cannot take back.*publication from a session is blocked/s], ['acp-mcp-call delegate_task -\n', /^flow: `acp-mcp-call` in the shell would run T3's /],
    ]) for (const stdout of send(line)) denied(stdout, pattern, `input ${line}`)
    for (const stdout of send('gh pr merge 12 --squash\n', managed)) denied(stdout, /it runs `gh pr merge`.*land-merge\.mjs/s, 'input gh pr merge in a managed repo')
    for (const line of ['gh pr merge 12 --squash\n', 'git push origin HEAD\n', 'y\n', '']) for (const stdout of send(line)) allowed(stdout, `input ${JSON.stringify(line)}`)
    for (const args of [{ Action: 'list' }, { Action: 'status', TaskId: 't' }, { Action: 'kill', TaskId: 't' }]) allowed(guard(call('manage_task', args)), `manage_task ${args.Action}`)
    denied(guard(call('manage_task', { Action: 'send_input', TaskId: 't' })), /without an inspectable Input/, 'manage_task send_input with no Input')
    denied(guard(call('send_command_input', { CommandId: 'c', Input: 7 })), /without an inspectable Input/, 'send_command_input with an Input that is no string')
    ok('input sent to a running task through manage_task send_input or send_command_input gets run_command\'s rules in every session, and manage_task\'s other actions run')
  }

  section('unreadable calls and internal errors are denies, never {} and never empty')
  {
    for (const body of ['', '{', 'null', '[]', '"text"', '7', '{}', '{"toolCall":{}}', '{"toolCall":{"name":""}}']) {
      denied(guard(body), /could not be read/, `unreadable ${JSON.stringify(body)}`)
      denied(child(body), /could not be read/, `child unreadable ${JSON.stringify(body)}`)
    }
    denied(guard(call('run_command', { CommandLine: 42 })), /without an inspectable CommandLine/, 'a CommandLine that is not a string')
    allowed(guard({ ...call('read_file', {}), toolCall: { id: 'x', name: 'read_file' } }), 'a call with no args')

    const broken = (file, text) => {
      const copy = join(tmp, `broken-${file.replace(/\W/g, '-')}`)
      for (const dir of ['hooks', 'lib']) cpSync(join(ROOT, dir), join(copy, dir), { recursive: true })
      writeFileSync(join(copy, file), text)
      return join(copy, 'hooks', 'scripts', 'agy-guard.mjs')
    }
    const policy = broken('lib/child-policy.mjs', 'throw new Error("smoke boom in child-policy")\n')
    denied(guard(call('invoke_subagent', {}), { script: policy, thread: CHILD_THREAD }), /^flow: agy-guard could not check this call \(smoke boom in child-policy\), so it is denied\.$/, 'a child policy that throws')
    allowed(guard(call('read_file', {}), { script: policy }), 'an ordinary call never loads the broken policy')
    const wire = broken('hooks/scripts/wire.mjs', 'export const x = ;\n')
    denied(guard(call('read_file', {}), { script: wire }), /^flow: agy-guard could not check this call \(.+\), so it is denied\.$/, 'a wire.mjs that fails to parse')
    ok('a body it cannot read is denied, in a child or not, and a policy or wire module that fails to load is a deny naming the error')
  }

  section('an ordinary call loads no policy')
  {
    const tracer = join(tmp, 'trace.mjs')
    writeFileSync(tracer, `import fs from 'node:fs'
import { registerHooks } from 'node:module'
const resolved = []
registerHooks({ resolve(specifier, context, next) { const found = next(specifier, context); resolved.push(found.url); return found } })
process.on('exit', () => { fs.writeFileSync(process.env.GUARD_TRACE, JSON.stringify({ resolved, builtins: process.moduleLoadList })) })
`)
    const traced = (input, thread) => {
      const out = join(tmp, `trace-${checks}-${Math.random().toString(36).slice(2)}.json`)
      const stdout = guard(input, { thread, nodeArgs: ['--import', pathToFileURL(tracer).href], extra: { GUARD_TRACE: out } })
      return { stdout, ...JSON.parse(readFileSync(out, 'utf8')) }
    }
    const POLICY = /\/lib\/(child-policy|hook-policy|git-policy|gh-exec)\.mjs$/
    for (const name of ['read_file', 'view_file', 'invoke_subagent', 'mcp_other_tool', 'browser_subagent', 'notify_user', 'list_resource_templates']) {
      const { stdout, resolved, builtins } = traced(call(name, { Path: '/x' }))
      allowed(stdout, name)
      assert.deepEqual(resolved.filter((url) => POLICY.test(url)), [], `${name} loaded a policy module`)
      assert.ok(!builtins.some((entry) => /child_process|crypto/.test(entry)), `${name} loaded node:child_process or node:crypto`)
    }
    const { resolved } = traced(call('invoke_subagent', {}), CHILD_THREAD)
    assert.ok(resolved.some((url) => url.endsWith('/lib/child-policy.mjs')), 'the tracer saw no policy load in a child, so it proves nothing')
    ok('outside a child, a call that is no shell, edit or call_mcp_tool call and neither of T3\'s two tools loads no policy module, node:child_process or node:crypto')
  }

  section('the root hooks.json, as agy runs it')
  {
    const hooks = JSON.parse(readFileSync(join(ROOT, 'hooks.json'), 'utf8'))
    assert.deepEqual(hooks, {
      'flow-session': { SessionStart: [{ type: 'command', command: 'node ./hooks/scripts/inject-charter.mjs session antigravity', timeout: 5 }] },
      'flow-guard': { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'node ./hooks/scripts/agy-guard.mjs', timeout: 10 }] }] },
    })
    // agy runs a command through `sh -c` in the folder holding hooks.json, with PLUGIN_ROOT set.
    const sh = (command, input, thread) => {
      const childEnv = { ...env, PLUGIN_ROOT: ROOT }
      if (thread !== undefined) childEnv.T3CODE_THREAD_ID = thread
      const run = spawnSync('sh', ['-c', command], { cwd: ROOT, input, encoding: 'utf8', env: childEnv })
      assert.equal(run.status, 0, `${command}: ${run.stderr}`)
      return run.stdout
    }
    const session = JSON.parse(sh(hooks['flow-session'].SessionStart[0].command, JSON.stringify({ ...BASE, hookEventName: 'SessionStart' })))
    const charter = session.injectSteps[0].systemMessage.systemMessage
    assert.ok(charter.startsWith('<flow-charter>') && charter.includes(join(ROOT, 'principles')))
    const delegated = JSON.parse(sh(hooks['flow-session'].SessionStart[0].command, '{}', CHILD_THREAD)).injectSteps[0].systemMessage.systemMessage
    assert.ok(delegated.startsWith('<flow-charter scope="seat">') && delegated.length < charter.length)
    const pre = hooks['flow-guard'].PreToolUse[0].hooks[0].command
    allowed(sh(pre, JSON.stringify(call('read_file', {}))), 'the registered PreToolUse command')
    denied(sh(pre, JSON.stringify(call('invoke_subagent', {})), CHILD_THREAD), /no spawns/, 'the registered PreToolUse command in a child')
    for (const file of ['hooks/scripts/inject-charter.mjs', 'hooks/scripts/agy-guard.mjs', '.antigravity-plugin/plugin.json']) assert.ok(existsSync(join(ROOT, file)), file)
    ok('hooks.json registers inject-charter on SessionStart and agy-guard on PreToolUse matcher "*", and both run from the plugin folder through sh -c')
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log(`\nagy guard: ALL PASS (${checks} checks)`)
