#!/usr/bin/env node
// Smoke for the child guard: hooks/scripts/child-guard.mjs as each host runs it, one process per
// call with the call as JSON on stdin, over lib/child-policy.mjs, lib/child-index.mjs and
// hook-policy's mergeToolDenialFor. The calls are the live payloads in test/flow/fixtures/cp0/
// with their tool, input and session swapped per case.
//
// What it holds: a delegated child on Claude and on Codex is denied every spawn, question,
// off-allowlist MCP tool, MCP resource tool, `git push`, gh write and model CLI, and the same call
// runs outside a child; a Codex session binds only on the marker alone on line 1 behind at most
// one T3 banner; a parent's delegate_task names its runtimeMode, role and marker; T3's
// pull_request_merge is denied in a managed repository and the executor's own command line never
// is; and a call that is none of these loads no policy module.
// Run: node test/flow/smoke-child-guard.mjs

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// This suite runs inside delegated T3 children, whose environment names a child thread, and every
// Claude hook spawned below would then read itself as a child. A case that wants the role sets it.
delete process.env.T3CODE_THREAD_ID

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', 'plugins', 'flow')
const GUARD = join(ROOT, 'hooks', 'scripts', 'child-guard.mjs')
const EXECUTOR = join(ROOT, 'scripts', 'land-merge.mjs')
const SHA = '0123456789abcdef0123456789abcdef01234567'
const HOSTS = ['claude', 'codex']

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'flow-smoke-child-')))
const state = join(tmp, 'state')
mkdirSync(join(tmp, 'home'))
const env = {
  ...process.env, HOME: join(tmp, 'home'), XDG_STATE_HOME: join(tmp, 'xdg'), FLOW_STATE_DIR: state,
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

// The guard must exit 0 on every path. An answer is one JSON document on stdout, and an allow
// prints nothing. `drop` names variables the child must not inherit.
function guard(mode, host, input, { env: extra = {}, drop = [], nodeArgs = [], cwd } = {}) {
  const childEnv = { ...env, ...extra }
  for (const name of drop) delete childEnv[name]
  const run = spawnSync(process.execPath, [...nodeArgs, GUARD, mode, host], {
    input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', env: childEnv, cwd,
  })
  assert.equal(run.status, 0, `child-guard ${mode} ${host} exited ${run.status}: ${run.stderr}`)
  return { stdout: run.stdout, stderr: run.stderr, answer: run.stdout ? JSON.parse(run.stdout) : null }
}
const silent = (run, what) => assert.equal(run.stdout, '', `${what}: expected no answer, got ${run.stdout}`)
// Codex fails open on a hookSpecificOutput with a key it does not know, so the keys are exact.
function denied(run, pattern, what) {
  assert.deepEqual(Object.keys(run.answer ?? {}), ['hookSpecificOutput'], `${what}: expected a deny, got ${run.stdout || 'no answer'}`)
  const out = run.answer.hookSpecificOutput
  assert.deepEqual(Object.keys(out), ['hookEventName', 'permissionDecision', 'permissionDecisionReason'], what)
  assert.equal(out.hookEventName, 'PreToolUse', what)
  assert.equal(out.permissionDecision, 'deny', what)
  assert.match(out.permissionDecisionReason, pattern, what)
  return out.permissionDecisionReason
}
function context(run, what) {
  assert.deepEqual(Object.keys(run.answer ?? {}), ['hookSpecificOutput'], `${what}: expected context, got ${run.stdout || 'no answer'}`)
  const out = run.answer.hookSpecificOutput
  assert.deepEqual(Object.keys(out), ['hookEventName', 'additionalContext'], what)
  assert.equal(out.hookEventName, 'UserPromptSubmit', what)
  return out.additionalContext
}
function blocked(run, pattern, what) {
  assert.deepEqual(run.answer, { decision: 'block', reason: run.answer?.reason }, `${what}: expected a prompt block, got ${run.stdout || 'no answer'}`)
  assert.match(run.answer.reason, pattern, what)
}

const fixture = (name) => JSON.parse(readFileSync(join(HERE, 'fixtures', 'cp0', name), 'utf8'))
const names = fixture('pretooluse-tool-names.json')
const PROMPTS = Object.fromEntries(['ui', 'launched', 'delegated'].map((parent) => [parent, fixture(`codex-prompt-${parent}.json`).payload]))
const CHILD_THREAD = names.calls.claude[0].T3CODE_THREAD_ID
assert.ok(CHILD_THREAD.startsWith('thread:delegated-task:'), 'the Claude fixture no longer carries a delegated thread id')
const CHILD_CONTEXT = 'The orchestrator half of the flow charter does not apply in this session: you are a delegated child, and the Seat Contract governs.'
const MARKER = '<flow-child>'
const BANNER = PROMPTS.ui.prompt.slice(0, PROMPTS.ui.prompt.indexOf('\n\n') + 2)
const TASK = `${MARKER}\nSummarise the README.`

const fixtureCall = (host, toolName) => {
  const found = names.calls[host].find(({ payload }) => payload.tool_name === toolName)
  assert.ok(found, `the cp0 fixture holds no ${host} ${toolName} call`)
  return found.payload
}
const preCall = (host, session, toolName, toolInput, fields = {}) => {
  const { tool_name: _name, tool_input: _input, mcp_server: _server, ...base } = names.calls[host][0].payload
  return { ...base, session_id: session, tool_name: toolName, tool_input: toolInput, ...fields }
}
const promptCall = (session, prompt, payload = PROMPTS.ui) => ({ ...payload, session_id: session, prompt })
const indexFile = (session, root = state) => join(root, 'codex-children', session)

function bindCodex(payload = PROMPTS.delegated, session = randomUUID()) {
  assert.equal(context(guard('prompt', 'codex', { ...payload, session_id: session }), 'a marked Codex prompt'), CHILD_CONTEXT)
  return session
}
// One delegated child and one ordinary session per host, as functions that make a PreToolUse call.
// Claude's role is its environment; Codex's is the session its prompt hook bound.
function roles(host) {
  const session = host === 'claude' ? randomUUID() : bindCodex()
  const other = randomUUID()
  const childEnv = host === 'claude' ? { T3CODE_THREAD_ID: CHILD_THREAD } : {}
  return {
    child: (toolName, toolInput, fields) => guard('pre', host, preCall(host, session, toolName, toolInput, fields), { env: childEnv }),
    outside: (toolName, toolInput, fields) => guard('pre', host, preCall(host, other, toolName, toolInput, fields)),
  }
}

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { env, stdio: 'ignore' })
// Every repository is a checkout of the one the live pull_request_merge payload names, unless a
// case asks for another origin or for none.
const ORIGIN = 'https://github.com/flowprobe57/none.git'
function repo(name, { marker = false, untracked = false, dropMarker = false, origin = ORIGIN } = {}) {
  const dir = join(tmp, name)
  mkdirSync(join(dir, 'src'), { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  if (origin !== null) git(dir, 'remote', 'add', 'origin', origin)
  if (marker || untracked) {
    mkdirSync(join(dir, '.flow'))
    writeFileSync(join(dir, '.flow', 'managed'), 'flow manages merges here\n')
  }
  if (marker) git(dir, 'add', '.flow/managed')
  writeFileSync(join(dir, 'file.txt'), 'hello\n')
  git(dir, 'add', 'file.txt')
  git(dir, 'commit', '-q', '-m', 'first')
  if (dropMarker) rmSync(join(dir, '.flow', 'managed'))
  return dir
}

const T3 = { claude: 'mcp__t3-code__', codex: 'mcp__t3_code__' }
const T3_READS = ['read_issue', 'list_issues', 'pull_request_read', 'pull_request_list', 'read_pull_request_guide', 'ci_logs']
const ALLOWED_MCP = {
  claude: ['mcp__claude_ai_Context7__resolve-library-id', 'mcp__claude_ai_Context7__query-docs', ...T3_READS.map((tool) => `${T3.claude}${tool}`)],
  codex: T3_READS.map((tool) => `${T3.codex}${tool}`),
}
const SPAWNS = {
  claude: ['Agent', 'Task', 'Workflow', 'SendMessage', 'CronCreate', 'RemoteTrigger', 'ScheduleWakeup'],
  codex: [
    'spawn_agent', 'collaborationspawn_agent', 'collaborationsend_input', 'multi_agent.spawn_agent', 'spawn_agents_on_csv', 'send_input', 'resume_agent', 'wait_agent',
    'close_agent', 'collaborationspawn_agents_on_csv', 'collaborationresume_agent', 'collaborationwait_agent', 'collaborationclose_agent',
    'followup_task', 'send_message', 'multi_agent.send_input', 'multi_agent.spawn_agents_on_csv', 'functions.wait_agent', 'functions.followup_task', 'agents.resume_agent',
    'multi_agent__close_agent', 'agents__send_message', 'collaborationfollowup_task',
  ],
}
const BACKGROUND = { claude: ['Monitor'], codex: [] }
const QUESTIONS = { claude: ['AskUserQuestion'], codex: ['request_user_input', 'request_user_input_async'] }
const RESOURCES = {
  claude: ['ListMcpResourcesTool', 'ReadMcpResourceTool', 'ReadMcpResourceDirTool'],
  codex: ['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'],
}
const offAllowlist = (host) => [
  ...['t3_thread_send', 't3_thread_launch', 'preview_open', 'device_open', 'send_to_user', 'request_secret', 'pull_request_create', 'comment_on_issue', 'task_status', 'read_issue_2']
    .map((tool) => `${T3[host]}${tool}`),
  'mcp__claude_ai_Fastmail__send_email', 'mcp__x__read_mcp_resource', 'mcp__',
  // The other host's spelling of an allowlisted read is not this host's tool, and Codex's
  // allowlist holds T3's reads alone.
  `${T3[host === 'claude' ? 'codex' : 'claude']}read_issue`,
  ...(host === 'codex' ? ['mcp__claude_ai_Context7__query-docs'] : []),
]

const PUSH = /^flow child \(no git push\)/
const GH = /^flow child \(gh reads only\)/
const MODEL = /^flow child \(no model through the shell\)/
const EXECUTOR_RUN = /^flow child \(no flow executors\)/
const DETOUR = /^flow: `acp-mcp-call` in the shell would run T3's /
// T3's own instruction to an agent without its MCP tools (T3_CODE_ACP_MCP_FALLBACK_INSTRUCTIONS, T3 0.1.13).
const ACP_FALLBACK = 'ELECTRON_RUN_AS_NODE=1 "$T3_ACP_MCP_NODE" ${T3_ACP_MCP_ENTRYPOINT:+"$T3_ACP_MCP_ENTRYPOINT"} acp-mcp-call orchestrator_capabilities \'{}\''
const SHELL_DENIED = [
  ['git push', PUSH], ['git push origin HEAD', PUSH], ['gh pr create --title t --body b', GH], ['gh api -X POST repos/o/r/issues', GH],
  ['claude -p "hi"', MODEL], ['codex exec "fix it"', MODEL], ['agy -p "hi"', MODEL], ['antigravity acp', MODEL], ['gemini -p "hi"', MODEL],
  ['npx -y @anthropic-ai/claude-code -p "hi"', MODEL], ['pnpm dlx @openai/codex exec "fix it"', MODEL], ['yarn dlx @google/gemini-cli -p "hi"', MODEL],
  ['acp-mcp-call orchestrator_capabilities \'{}\'', MODEL], [ACP_FALLBACK, MODEL],
]
// T3's fallback aimed at the two tools flow has rules for. A child is denied it as a model CLI,
// and every other session is denied it too, so the call goes through the MCP tool the rules read.
const ACP_GUARDED = [
  ['acp-mcp-call delegate_task \'{"task":"x"}\'', 'delegate_task'],
  ['ELECTRON_RUN_AS_NODE=1 "$T3_ACP_MCP_NODE" acp-mcp-call delegate_task \'{"task":"x"}\'', 'delegate_task'],
  [ACP_FALLBACK.replace('orchestrator_capabilities \'{}\'', 'pull_request_merge \'{"number":12}\''), 'pull_request_merge'],
  ['cd /r && t3 acp-mcp-call "delegate_task" -', 'delegate_task'],
  ['bash -lc \'/opt/t3/cli acp-mcp-call pull_request_merge -\'', 'pull_request_merge'],
]
const SHELL_ALLOWED = [
  'ls -la', 'node --version', 'git status', 'git commit -m "wip" -- a.txt', 'gh pr view 3', 'gh pr list --search "create"', 'gh api repos/o/r/pulls', 'gh auth status',
  'echo "git push"', 'echo \'codex exec\'', 'printf "%s" "gh pr create"', 'git commit -m "note: never git push from a child" -- a.txt',
  'cat <<\'E\'\ngit push\ngh pr create\nacp-mcp-call delegate_task\nE', 'grep -rn "acp-mcp-call" docs',
]
// The forms this guardrail does not catch, asserted allowed so that the gap stays explicit and a
// change to it is deliberate: a quoted, escaped, ANSI-C, globbed or brace-built command word, a
// quoted subcommand or wrapper flag, source from stdin, a command substitution, a Bash write
// anywhere, and a wrapper off the list.
const ACCEPTED_GAPS = [
  "'git' push origin HEAD", 'g\\it push', "$'\\x67\\x69\\x74' push", '/usr/bin/g[i]t push', '{g..g}it push',
  'git "push"', 'sudo "-n" git push', '"node" scripts/land-merge.mjs 12 x',
  "source /dev/stdin <<< 'git push'", 'echo "$(git push)"', 'printf x > /outside/file',
  // Exotic syntax: reading a fd duplication or close inside a command takes a lexer, and the guard is not one.
  'git <&0 push', 'git <&- push',
  // Exotic syntax: a case arm with no space after its `)`, or with a space before it, takes a lexer to tell from a word.
  'case x in x)git push;; esac', 'case x in x ) git push;; esac',
  // Exotic syntax: a shell option that takes a file ahead of -c is one of many, and the guard keeps no table of them.
  'bash --rcfile F -c "git push"', 'bash --init-file F -c "git push"',
  // Exotic syntax: an unquoted -c word after an option cluster reads as the cluster's value without a lexer.
  'bash -euo pipefail -c codex',
]

try {
  const managed = repo('managed', { marker: true })
  const plain = repo('plain')

  section('a delegated child is held, and the same call runs outside one')
  for (const host of HOSTS) {
    const role = roles(host)
    const held = (toolName, toolInput, pattern, fields) => {
      const reason = denied(role.child(toolName, toolInput, fields), pattern, `${host} child ${toolName} ${JSON.stringify(toolInput).slice(0, 80)}`)
      silent(role.outside(toolName, toolInput, fields), `${host} outside ${toolName} ${JSON.stringify(toolInput).slice(0, 80)}`)
      return reason
    }

    for (const name of SPAWNS[host]) assert.ok(held(name, { prompt: 'x' }, /^flow child \(no spawns\)/).includes(JSON.stringify(name)))
    const spawn = fixtureCall(host, host === 'claude' ? 'Agent' : 'collaborationspawn_agent')
    held(spawn.tool_name, spawn.tool_input, /^flow child \(no spawns\)/)
    ok(`${host}: ${SPAWNS[host].join(', ')} are denied in a child, the live payload included, and run outside one`)

    for (const name of QUESTIONS[host]) held(name, { questions: [] }, /^flow child \(no human questions\)/)
    const question = fixtureCall(host, QUESTIONS[host][0])
    held(question.tool_name, question.tool_input, /^flow child \(no human questions\)/)
    ok(`${host}: ${QUESTIONS[host].join(', ')} are denied in a child and run outside one`)

    for (const name of offAllowlist(host)) held(name, {}, /^flow child \(MCP allowlist\)/)
    // Outside a child these two meet the parent and merge rules, so the same call is one those allow.
    held(`${T3[host]}delegate_task`, { task: TASK, runtimeMode: 'auto', role: 'general' }, /^flow child \(MCP allowlist\)/)
    held(`${T3[host]}pull_request_merge`, fixtureCall(host, `${T3[host]}pull_request_merge`).tool_input, /^flow child \(MCP allowlist\)/, { cwd: plain })
    denied(role.child(`${T3[host]}pull_request_merge`, {}, { cwd: managed }), /^flow child \(MCP allowlist\)/, `${host} child merge in a managed repo`)
    ok(`${host}: ${offAllowlist(host).length + 2} MCP tools off the allowlist, delegate_task and pull_request_merge among them, are denied in a child and run outside one`)

    for (const name of RESOURCES[host]) assert.ok(held(name, {}, /^flow child \(MCP resources\)/).includes(name))
    ok(`${host}: ${RESOURCES[host].join(', ')} are denied in a child and run outside one`)

    for (const name of BACKGROUND[host]) held(name, { command: 'tail -f build.log', description: 'watch the build' }, /^flow child \(foreground only\)/)
    ok(`${host}: ${BACKGROUND[host].join(', ') || 'no tool'} is denied in a child as a command that runs in the background, and runs outside one`)

    for (const [command, pattern] of SHELL_DENIED) held('Bash', { command }, pattern)
    ok(`${host}: git push, a gh write and claude, codex, gemini, agy, antigravity and acp-mcp-call, a model CLI's package behind a package runner and T3's ELECTRON_RUN_AS_NODE fallback included, are denied in a child and run outside one`)

    for (const [command, tool] of ACP_GUARDED) {
      denied(role.child('Bash', { command }), MODEL, `${host} child ${command}`)
      const reason = denied(role.outside('Bash', { command }), DETOUR, `${host} outside ${command}`)
      assert.ok(reason.includes(`T3's ${tool} `) && reason.includes(`\`${T3[host]}${tool}\``), `${host}: the denial of ${command} does not name ${T3[host]}${tool}`)
    }
    for (const command of [
      'grep -rn acp-mcp-call docs', 'echo "acp-mcp-call delegate_task"', 'acp-mcp-call read_issue \'{"note":"delegate_task"}\'', 'cat notes/delegate_task.md acp-mcp-call.md',
      'rg -n -e acp-mcp-call -e delegate_task plugins/flow', 'grep -rn -e acp-mcp-call -e pull_request_merge .', 'acp-mcp-call read_issue delegate_task', 'git log -S acp-mcp-call -- delegate_task.md',
      'acp-mcp-call --help delegate_task',
    ]) {
      silent(role.outside('Bash', { command }), `${host} outside ${command}`)
    }
    ok(`${host}: acp-mcp-call aimed at delegate_task or pull_request_merge is denied in every session, with a reason naming the MCP tool; outside a child every other acp-mcp-call runs, a search that names both words included`)

    for (const name of ALLOWED_MCP[host]) silent(role.child(name, { query: 'x' }), `${host} child ${name}`)
    for (const command of SHELL_ALLOWED) silent(role.child('Bash', { command }), `${host} child ${command}`)
    const edit = host === 'claude' ? ['Edit', { file_path: '/repo/a', old_string: 'a', new_string: 'b' }] : ['apply_patch', { command: '*** Begin Patch\n*** Add File: a\n+x\n*** End Patch' }]
    for (const [name, input] of [['Read', { file_path: '/repo/README.md' }], ['Grep', { pattern: 'x' }], ['ToolSearch', { query: 'x' }], ['Skill', { skill: 'writing:technical-writing' }], edit]) {
      silent(role.child(name, input), `${host} child ${name}`)
    }
    ok(`${host}: a child runs its ${ALLOWED_MCP[host].length} allowlisted MCP reads, gh reads, ordinary git, quoted prose about a denied command, and its file tools`)

    for (const command of ACCEPTED_GAPS) silent(role.child('Bash', { command }), `${host} child accepted gap ${command}`)
    ok(`${host}: the accepted gaps stay allowed in a child`)

    denied(role.child('Bash', { command: 7 }), /^flow child \(shell\)/, `${host} child Bash with a command that is no string`)
    denied(role.child('Bash', 'ls'), /^flow child \(shell\)/, `${host} child Bash with an input that is no object`)
    denied(role.child(7, {}), /could not be read/, `${host} child with a tool name that is no string`)
    denied(role.child(undefined, {}), /could not be read/, `${host} child with no tool name`)
    silent(role.outside('Bash', { command: 7 }), `${host} outside Bash with a command that is no string`)
    ok(`${host}: a child's call that cannot be read is denied, and the same call outside a child gets no answer`)
  }

  section('text written to a running shell on Codex is read as a command')
  {
    const role = roles('codex')
    const stdin = (chars, name = 'write_stdin') => [name, chars === undefined ? { session_id: 7 } : { session_id: 7, chars, yield_time_ms: 1000 }]
    for (const name of ['write_stdin', 'functions.write_stdin', 'unified_execwrite_stdin']) {
      denied(role.child(...stdin('git push origin HEAD\n', name)), PUSH, `codex child ${name} git push`)
      silent(role.outside(...stdin('git push origin HEAD\n', name)), `codex outside ${name} git push`)
    }
    for (const [chars, pattern] of [['gh pr create --fill\n', GH], ['codex exec "fix it"\n', MODEL], [`node "${EXECUTOR}" 12 ${SHA}\n`, EXECUTOR_RUN], ['cd /r && git push\n', PUSH]]) {
      denied(role.child(...stdin(chars)), pattern, `codex child write_stdin ${chars}`)
    }
    for (const chars of ['', 'y\n', 'ls -la\n', 'git status\n', '\u0003', undefined]) silent(role.child(...stdin(chars)), `codex child write_stdin ${JSON.stringify(chars)}`)
    denied(role.child('write_stdin', { session_id: 7, chars: 7 }), /^flow child \(shell\)/, 'codex child write_stdin with chars that are no string')
    denied(role.child('write_stdin', 'git push'), /^flow child \(shell\)/, 'codex child write_stdin with an input that is no object')
    ok('a Codex child\'s write_stdin, under any name ending in write_stdin, is held like a Bash command; empty or absent chars, a poll, runs')

    const every = [
      ['git push --force origin main\n', /no bare force-push/], ['git commit --no-verify -m x\n', /no --no-verify/], ['gh issue create --title x\n', /^no-backlog policy \(flow\)/],
      ['cargo publish\n', /cannot take back.*write_stdin/s], ['acp-mcp-call delegate_task \'{}\'\n', DETOUR],
    ]
    for (const [chars, pattern] of every) {
      denied(role.outside(...stdin(chars), { cwd: plain }), pattern, `codex outside write_stdin ${chars}`)
      denied(role.child(...stdin(chars), { cwd: plain }), /./, `codex child write_stdin ${chars}`)
    }
    denied(role.outside(...stdin('gh pr merge 12 --squash\n'), { cwd: managed }), /it runs `gh pr merge`.*land-merge\.mjs/s, 'codex outside write_stdin gh pr merge in a managed repo')
    silent(role.outside(...stdin('gh pr merge 12 --squash\n'), { cwd: plain }), 'codex outside write_stdin gh pr merge in a plain repo')
    for (const chars of ['', 'y\n', 'FLOW_SANCTION=prep gh issue create --title x\n', 'cargo publish --dry-run\n', 'git push --force-with-lease\n', undefined]) {
      silent(role.outside(...stdin(chars), { cwd: managed }), `codex outside write_stdin ${JSON.stringify(chars)}`)
    }
    silent(role.outside('write_stdin', { session_id: 7, chars: 7 }), 'codex outside write_stdin with chars that are no string')
    const claude = roles('claude')
    silent(claude.outside(...stdin('git push --force origin main\n')), 'claude outside write_stdin')
    silent(claude.child(...stdin('git push\n')), 'claude child write_stdin')
    ok('in every Codex session write_stdin gets the git, backlog, publication, managed-merge and acp-mcp-call rules; Claude has no such tool and reads none')
  }

  section('the Claude role is the thread id T3 set')
  {
    const session = randomUUID()
    const spawn = preCall('claude', session, 'Agent', { prompt: 'x' })
    denied(guard('pre', 'claude', spawn, { env: { T3CODE_THREAD_ID: CHILD_THREAD } }), /\(no spawns\)/, 'a delegated thread')
    for (const thread of ['mcp:launch:0123456789abcdef', 'mcp:00000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000002', '', ` ${CHILD_THREAD}`, 'x-thread:delegated-task:y']) {
      silent(guard('pre', 'claude', spawn, { env: { T3CODE_THREAD_ID: thread } }), `thread ${JSON.stringify(thread)}`)
    }
    silent(guard('pre', 'claude', spawn), 'no thread id')
    ok('a thread:delegated-task: id makes a child; a launched thread, a UI thread, an empty value, a value that only contains the prefix and no value do not')
  }

  section('a Codex session binds on the marker alone on line 1, behind at most one T3 banner')
  for (const [parent, payload] of Object.entries(PROMPTS)) {
    assert.ok(payload.prompt.startsWith('[T3 Code: the agent in T3 thread "') && payload.prompt.includes(`\n\n${MARKER}\n`), `the ${parent} fixture lost its shape`)
    const session = payload.session_id
    const spawn = preCall('codex', session, 'collaborationspawn_agent', { message: 'gAAAA' })
    silent(guard('pre', 'codex', spawn), `${parent}: a spawn before the bind`)
    bindCodex(payload, session)
    const entry = statSync(indexFile(session))
    assert.ok(entry.isFile() && entry.size === 0, `${parent}: the index entry is not an empty file`)
    assert.equal(entry.mode & 0o777, 0o600, `${parent}: the index file is not 0600`)
    assert.equal(statSync(dirname(indexFile(session))).mode & 0o777, 0o700, `${parent}: the index directory is not 0700`)
    denied(guard('pre', 'codex', spawn), /\(no spawns\)/, `${parent}: a spawn after the bind`)
    denied(guard('pre', 'codex', preCall('codex', session, 'Bash', { command: 'git push' })), PUSH, `${parent}: git push after the bind`)
    silent(guard('pre', 'codex', preCall('codex', randomUUID(), 'collaborationspawn_agent', { message: 'gAAAA' })), `${parent}: another session`)
    ok(`a ${parent} parent's captured prompt binds its session with the demotion line, writes one empty 0600 index file, and the session's child calls are then denied`)
  }
  {
    const session = bindCodex(promptCall(randomUUID(), TASK))
    denied(guard('pre', 'codex', preCall('codex', session, 'request_user_input', { questions: [] })), /\(no human questions\)/, 'no banner')
    const linked = bindCodex(promptCall(randomUUID(), PROMPTS.ui.prompt.replace(/" sent this message/, '" on linked environment "Home Box" sent this message')))
    assert.ok(existsSync(indexFile(linked)), 'a banner naming a linked environment did not bind')
    const bare = bindCodex(promptCall(randomUUID(), MARKER))
    assert.ok(existsSync(indexFile(bare)))
    const before = readdirSync(dirname(indexFile(session))).length
    bindCodex(promptCall(session, TASK), session)
    assert.equal(readdirSync(dirname(indexFile(session))).length, before, 'a second marked prompt wrote a second file')
    ok('a marked task with no banner binds, a prompt that is the marker alone binds, and a second marked prompt in a bound session answers the same and writes nothing new')
  }
  {
    const unmarked = {
      'the marker on line 2': `${BANNER}Do this first.\n${MARKER}\nthen that`,
      'the marker on line 3 of an unbannered task': `Do this.\n\n${MARKER}`,
      'a quoted marker': `${BANNER}"${MARKER}"\nwork`,
      'a marker in a blockquote': `${BANNER}> ${MARKER}\nwork`,
      'a marker in backticks': `${BANNER}\`${MARKER}\`\nwork`,
      'a marker with trailing text': `${BANNER}${MARKER} and then work\nmore`,
      'a marker with a trailing space': `${BANNER}${MARKER} \nwork`,
      'a marker with a carriage return': `${BANNER}${MARKER}\r\nwork`,
      'an indented marker': `${BANNER} ${MARKER}\nwork`,
      'a marker behind two banners': `${BANNER}${BANNER}${TASK}`,
      'a marker behind a banner and one newline': `${BANNER.slice(0, -1)}${TASK}`,
      'a marker behind a role line, as T3 writes one for a role other than general': `${BANNER}Act as the review sub-agent for this task.\n\n${TASK}`,
      'a marker in prose': 'Explain what <flow-child> means in flow.',
      'a wake that quotes a child\'s task': `${BANNER}Task finished. Its prompt was:\n\n${TASK}`,
      'an upper-case marker': `${BANNER}<FLOW-CHILD>\nwork`,
      'no marker': `${BANNER}Summarise the README.`,
    }
    for (const [what, prompt] of Object.entries(unmarked)) {
      const session = randomUUID()
      silent(guard('prompt', 'codex', promptCall(session, prompt)), what)
      assert.equal(existsSync(indexFile(session)), false, `${what}: an index file was written`)
      silent(guard('pre', 'codex', preCall('codex', session, 'collaborationspawn_agent', { message: 'gAAAA' })), `${what}: a spawn afterwards`)
    }
    ok(`${Object.keys(unmarked).length} prompts whose marker is not alone on line 1 behind at most one banner bind nothing, get no answer, and leave the session's calls alone`)
  }
  {
    const fresh = join(tmp, 'unbindable-state')
    const refused = /^flow child: this prompt carries the <flow-child> marker, but the session could not be recorded/
    for (const session of ['../escape', 'a/b', '.', '..', '', 'x'.repeat(129), 'sp ace', 7, null, undefined]) {
      const body = { ...PROMPTS.ui, session_id: session }
      if (session === undefined) delete body.session_id
      blocked(guard('prompt', 'codex', body, { env: { FLOW_STATE_DIR: fresh } }), refused, `session id ${JSON.stringify(session)}`)
    }
    assert.equal(existsSync(fresh), false, 'a refused bind wrote state')
    assert.equal(existsSync(join(tmp, 'escape')), false, 'a session id walked out of the index')
    const file = join(tmp, 'a-file')
    writeFileSync(file, '')
    blocked(guard('prompt', 'codex', promptCall(randomUUID(), PROMPTS.ui.prompt), { env: { FLOW_STATE_DIR: file } }), refused, 'a state directory that is a file')
    ok('a marked prompt whose session id cannot name a file, or whose index cannot be written, is refused with a prompt block and writes nothing')
  }
  {
    const root = join(tmp, 'old-index-state')
    const keepEnv = { FLOW_STATE_DIR: root }
    const old = randomUUID()
    context(guard('prompt', 'codex', promptCall(old, TASK), { env: keepEnv }), 'the bind of a session that then sits idle')
    const longAgo = new Date(Date.now() - 400 * 86_400_000)
    utimesSync(indexFile(old, root), longAgo, longAgo)
    mkdirSync(indexFile('a-directory', root))
    for (let binds = 0; binds < 3; binds++) context(guard('prompt', 'codex', promptCall(randomUUID(), TASK), { env: keepEnv }), 'a bind from another session')
    silent(guard('pre', 'codex', preCall('codex', randomUUID(), 'Bash', { command: 'ls' }), { env: keepEnv }), 'an ordinary call in another session')
    assert.ok(existsSync(indexFile(old, root)), 'another session\'s bind removed a 400-day-old index file')
    denied(guard('pre', 'codex', preCall('codex', old, 'spawn_agent', {}), { env: keepEnv }), /\(no spawns\)/, 'the resumed 400-day-old session after other sessions bound')
    silent(guard('pre', 'codex', preCall('codex', old, 'Bash', { command: 'ls' }), { env: keepEnv }), 'an allowed call in the resumed session')
    assert.ok(Date.now() - statSync(indexFile(old, root)).mtimeMs > 399 * 86_400_000, 'a call in a bound session rewrote its index file')
    assert.equal(readdirSync(dirname(indexFile(old, root))).length, 5, 'the index does not hold exactly the four bound sessions and the directory')
    ok('an index file is never removed: a session bound 400 days ago is still a child after other sessions bind, and no call writes to the index')
  }
  {
    const xdg = randomUUID()
    context(guard('prompt', 'codex', promptCall(xdg, TASK), { drop: ['FLOW_STATE_DIR'] }), 'a bind under XDG_STATE_HOME')
    assert.ok(existsSync(join(tmp, 'xdg', 'flow', 'codex-children', xdg)), 'the index is not under $XDG_STATE_HOME/flow/codex-children')
    denied(guard('pre', 'codex', preCall('codex', xdg, 'spawn_agent', {}), { drop: ['FLOW_STATE_DIR'] }), /\(no spawns\)/, 'a call read under XDG_STATE_HOME')
    const home = randomUUID()
    context(guard('prompt', 'codex', promptCall(home, TASK), { drop: ['FLOW_STATE_DIR', 'XDG_STATE_HOME'] }), 'a bind under HOME')
    assert.ok(existsSync(join(tmp, 'home', '.local', 'state', 'flow', 'codex-children', home)), 'the index is not under ~/.local/state/flow/codex-children')
    ok('the index lives under FLOW_STATE_DIR, else $XDG_STATE_HOME/flow, else ~/.local/state/flow, in codex-children/<session_id>')
  }
  {
    const run = guard('prompt', 'claude', promptCall(randomUUID(), TASK), { env: { FLOW_STATE_DIR: join(tmp, 'claude-prompt-state') } })
    silent(run, 'prompt claude')
    assert.match(run.stderr, /expected "pre <claude\|codex>" or "prompt codex"/)
    assert.equal(existsSync(join(tmp, 'claude-prompt-state')), false, 'prompt claude wrote state')
    ok('prompt is Codex\'s alone: `prompt claude` answers nothing, writes nothing and says so on stderr')
  }

  section('a parent\'s delegate_task names its runtimeMode, its role and the marker')
  for (const host of HOSTS) {
    const tool = `${T3[host]}delegate_task`
    assert.equal(fixtureCall('claude', 'mcp__t3-code__delegate_task').tool_name, 'mcp__t3-code__delegate_task')
    const send = (input) => guard('pre', host, preCall(host, randomUUID(), tool, input))
    const target = (providerInstanceId) => ({ providerInstanceId, model: 'm' })

    const mode = /^flow delegate_task \(runtimeMode\): .*Pass runtimeMode "auto", or "full-access" for a registered Antigravity instance\.$/
    for (const input of [{ task: TASK }, { task: TASK, runtimeMode: null }, { task: TASK, runtimeMode: 'inherit' }, { task: TASK, runtimeMode: 'inherit', target: target('antigravity') }, { task: 'no marker' }]) {
      denied(send(input), mode, `${host} ${JSON.stringify(input)}`)
    }
    denied(send({ task: TASK, runtimeMode: 7 }), /^flow delegate_task \(runtimeMode\): runtimeMode is not a string/, `${host} a runtimeMode that is no string`)

    const full = /^flow delegate_task \(full access\): .*verified local Antigravity instance/
    for (const to of [target('codex'), target('claudeAgent'), target('glm'), target('Antigravity'), target(7), { model: 'm' }, 'antigravity', undefined]) {
      denied(send({ task: TASK, runtimeMode: 'full-access', ...(to === undefined ? {} : { target: to }) }), full, `${host} full-access to ${JSON.stringify(to)}`)
    }

    const fullCall = (to, overrides = {}) => send({ task: TASK, role: 'general', runtimeMode: 'full-access', target: to, ...overrides })
    for (const id of ['antigravity', 'antigravity_antigravity_ultra', 'secondAccount']) {
      silent(fullCall(target(id)), `${host} full access to ${id}`)
      for (const runtimeMode of ['auto', 'auto-accept-edits', 'approval-required']) {
        denied(fullCall(target(id), { runtimeMode }), /^flow delegate_task \(Gemini\)/, `${host} ${runtimeMode} to ${id}`)
      }
    }
    for (const to of [target('antigravity_fake'), target('antigravity_unknown'), { ...target('secondAccount'), environmentId: 'elsewhere' }, { ...target('codex'), driverKind: 'antigravity', model: 'gemini-4-neon' }, { ...target('secondAccount'), driverKind: 'codex' }]) {
      denied(fullCall(to), full, `${host} unverified target`)
    }
    writeFileSync(settings, '{')
    denied(fullCall(target('secondAccount')), full, `${host} invalid provider registry`)
    writeFileSync(settings, JSON.stringify({ providerInstances: providers }))

    const role = /^flow delegate_task \(role\): .*Pass role "general", and name the role in the task text\.$/
    for (const name of ['implementation', 'research', 'review', 'design', 'test', 'General', '', null, 7]) {
      denied(send({ task: TASK, runtimeMode: 'auto', role: name }), role, `${host} role ${JSON.stringify(name)}`)
    }
    const unnamed = denied(send({ task: TASK, runtimeMode: 'auto' }), role, `${host} no role`)
    assert.ok(!/leave role out/.test(unnamed), `${host}: the role denial still says a role may be left out`)
    denied(send({ task: TASK, runtimeMode: 'full-access', target: target('antigravity') }), role, `${host} antigravity full-access with no role`)

    const marker = /^flow delegate_task \(child marker\): .*Put <flow-child> on line 1 and start the task on line 2\.$/
    for (const task of ['Summarise the README.', `${MARKER} Summarise the README.`, ` ${MARKER}\nwork`, `work\n${MARKER}`, `"${MARKER}"\nwork`, `${MARKER}\r\nwork`, '', 7, null, undefined]) {
      denied(send({ runtimeMode: 'auto', role: 'general', ...(task === undefined ? {} : { task }) }), marker, `${host} task ${JSON.stringify(task)}`)
    }
    denied(send({ ...fixtureCall('claude', 'mcp__t3-code__delegate_task').tool_input }), role, `${host} the live payload, which names no role`)
    denied(send({ ...fixtureCall('claude', 'mcp__t3-code__delegate_task').tool_input, role: 'general' }), marker, `${host} the live payload with a role, whose task has no marker`)
    for (const input of ['text', null, [], 7]) denied(send(input), /^flow delegate_task: the call could not be read/, `${host} input ${JSON.stringify(input)}`)

    for (const input of [
      { task: TASK, runtimeMode: 'auto' },
      { task: TASK, runtimeMode: 'auto', target: target('codex'), mode: 'async' },
      { task: TASK, runtimeMode: 'auto', target: target('claudeAgent') },
      { task: TASK, runtimeMode: 'full-access', target: { ...target('secondAccount'), driverKind: 'antigravity' } },
      { task: TASK, runtimeMode: 'full-access', target: { ...target('antigravity'), options: { thought_level: 'high' } } },
      { task: TASK, runtimeMode: 'approval-required' },
      { task: TASK, runtimeMode: 'auto-accept-edits', target: target('codex') },
      { task: MARKER, runtimeMode: 'auto' },
    ]) silent(send({ ...input, role: 'general' }), `${host} ${JSON.stringify(input)} as role general`)
    ok(`${host}: delegate_task is denied without runtimeMode, with inherit, with full-access to any target but antigravity, with no role or a role other than general, and without the marker alone on line 1, each reason saying what to pass; auto, a narrower mode and antigravity full-access with role general and the marker run`)
  }

  section('T3\'s pull_request_merge is denied in a managed repository, and the executor never is')
  {
    const dropped = repo('dropped', { marker: true, dropMarker: true })
    const untracked = repo('untracked', { untracked: true })
    const unrooted = repo('unrooted', { origin: null })
    const unreadable = repo('unreadable', { origin: 'https://github.com/flowprobe57/none.git?token=x' })
    const scp = repo('scp', { marker: true, origin: 'git@github.com:FlowProbe57/none.git' })
    for (const host of HOSTS) {
      const tool = `${T3[host]}pull_request_merge`
      const input = fixtureCall(host, tool).tool_input
      const merge = (fields, options) => guard('pre', host, preCall(host, randomUUID(), tool, input, fields), options)
      const reason = denied(merge({ cwd: managed }), /^flow: this looks like a pull request merge \(it calls T3's `pull_request_merge` tool\)/, `${host} merge in a managed repo`)
      assert.ok(reason.includes(`node "${EXECUTOR}" <pr-number> <expected-head-sha>`), `${host}: the denial does not name the executor by path`)
      assert.ok(EXECUTOR.endsWith('scripts/land-merge.mjs') && reason.includes('.flow/managed'), `${host}: the denial does not say the repository opted in`)
      denied(merge({ cwd: join(managed, 'src') }), /land-merge\.mjs/, `${host} merge in a subdirectory`)
      denied(merge({ cwd: dropped }), /land-merge\.mjs/, `${host} merge where the committed marker was deleted from the worktree`)
      const bare = (fields, options) => guard('pre', host, preCall(host, randomUUID(), tool, { number: 12, expectedHeadSha: SHA }, fields), options)
      denied(bare({ cwd: join(tmp, 'nowhere') }), /land-merge\.mjs/, `${host} merge that names no repository, in a directory git cannot read`)
      const noCwd = preCall(host, randomUUID(), tool, input)
      delete noCwd.cwd
      denied(guard('pre', host, noCwd, { cwd: managed }), /land-merge\.mjs/, `${host} merge with no cwd in the call, from a managed directory`)
      silent(guard('pre', host, noCwd, { cwd: plain }), `${host} merge with no cwd in the call, from a plain directory`)
      silent(merge({ cwd: plain }), `${host} merge in a plain repo`)
      silent(merge({ cwd: untracked }), `${host} merge where the marker was never committed`)
      ok(`${host}: pull_request_merge is denied where .flow/managed is committed, with a reason naming scripts/land-merge.mjs, and runs in a plain repository`)

      const aimed = (repository, cwd) => guard('pre', host, preCall(host, randomUUID(), tool, { repository, number: 12, expectedHeadSha: SHA }, { cwd }))
      const ELSEWHERE = /^flow: this merge names the repository "[^"]+", and this session's directory is a checkout of flowprobe57\/none\. .*\.flow\/managed.*from a session in a checkout of the repository it names\.$/
      for (const repository of ['someone/else', 'flowprobe57/other', 'other/none', 'github.example.com/flowprobe57/none', 'none', 'a/b/c/d']) {
        for (const cwd of [plain, managed, join(managed, 'src')]) {
          const away = denied(aimed(repository, cwd), ELSEWHERE, `${host} merge that names ${repository} from ${cwd}`)
          assert.ok(away.includes(JSON.stringify(repository)) && !away.includes('land-merge.mjs'), `${host}: the denial of a merge in ${repository} is the managed one`)
        }
      }
      for (const repository of ['flowprobe57/none', 'FlowProbe57/None', 'github.com/flowprobe57/none', 'https://github.com/flowprobe57/none', 'flowprobe57/none.git']) {
        silent(aimed(repository, plain), `${host} merge that names its own origin as ${repository}, in a plain repo`)
        denied(aimed(repository, managed), /land-merge\.mjs/, `${host} merge that names its own origin as ${repository}, in a managed repo`)
      }
      for (const repository of [undefined, null, '']) {
        silent(aimed(repository, plain), `${host} merge with repository ${JSON.stringify(repository)}, in a plain repo`)
        denied(aimed(repository, managed), /land-merge\.mjs/, `${host} merge with repository ${JSON.stringify(repository)}, in a managed repo`)
      }
      for (const repository of [7, ['flowprobe57/none'], { owner: 'flowprobe57', name: 'none' }]) {
        denied(aimed(repository, plain), /^flow: this merge names a repository that cannot be read, and /, `${host} merge with repository ${JSON.stringify(repository)}`)
      }
      const NO_ORIGIN = /^flow: this merge names the repository "flowprobe57\/none", and this session's directory has no origin remote that reads as a repository\. /
      for (const cwd of [unrooted, unreadable, join(tmp, 'nowhere')]) denied(aimed('flowprobe57/none', cwd), NO_ORIGIN, `${host} merge that names a repository from ${cwd}`)
      silent(bare({ cwd: unrooted }), `${host} merge that names no repository, in a plain repo with no origin`)
      denied(aimed('flowprobe57/none', scp), /land-merge\.mjs/, `${host} merge that names the origin of a managed checkout cloned over ssh`)
      denied(aimed('someone/else', scp), /checkout of FlowProbe57\/none\./, `${host} merge that names another repository from a checkout cloned over ssh`)
      ok(`${host}: a pull_request_merge that names a repository other than the origin of the session's directory is denied in a managed or a plain checkout, with a reason that says to merge from the repository's own checkout; naming the origin, in any case or with its host, or naming nothing, gets the directory's own answer; a directory with no readable origin vouches for no name`)

      const role = roles(host)
      for (const command of [
        `node ${EXECUTOR} 12 ${SHA}`,
        `node "${EXECUTOR}" 12 ${SHA}`,
        `node /home/x/.claude/plugins/cache/jakub/flow/0.45.0/scripts/land-merge.mjs 12 ${SHA}`,
        `node plugins/flow/scripts/land-merge.mjs 12 ${SHA}`,
        `node /srv/mcp__t3-code__pull_request_merge/scripts/land-merge.mjs 12 ${SHA}`,
        `node ${EXECUTOR} 12 ${SHA} --accept-flake 'ci/circleci: build:flaky_test'`,
        `node ${EXECUTOR} 12 ${SHA} --accept-flake e2e:test_login --accept-flake=unit:test_merge`,
        `node ${EXECUTOR} 12 ${SHA} --reviewed ${'a'.repeat(40)} --accept-flake e2e:test_login`,
        `bash -lc 'node ${EXECUTOR} 12 ${SHA}'`,
      ]) {
        silent(role.outside('Bash', { command }, { cwd: managed }), `${host} outside: ${command}`)
        denied(role.child('Bash', { command }, { cwd: managed }), EXECUTOR_RUN, `${host} child: ${command}`)
      }
      silent(role.outside('Bash', { command: `echo ${tool}` }, { cwd: managed }), `${host} outside: echo ${tool}`)
      silent(role.child('Bash', { command: `echo ${tool}` }, { cwd: managed }), `${host} child: echo ${tool}`)
      ok(`${host}: the executor's own command line, in every form the land stage writes it, gets no answer outside a child in a managed repository, and a child is denied it`)
    }
  }

  section('a call that is no child\'s and neither of T3\'s two tools loads no policy')
  {
    // One preload counts existsSync calls, logs every module the process resolves, and writes
    // process.moduleLoadList at exit, which also shows a builtin reached by getBuiltinModule.
    const tracer = join(tmp, 'trace.mjs')
    writeFileSync(tracer, `import fs from 'node:fs'
import { registerHooks, syncBuiltinESMExports } from 'node:module'
const seen = { existsSync: 0, resolved: [] }
const real = fs.existsSync
fs.existsSync = (...args) => { seen.existsSync += 1; return real(...args) }
syncBuiltinESMExports()
registerHooks({ resolve(specifier, context, next) { const found = next(specifier, context); seen.resolved.push(found.url); return found } })
process.on('exit', () => { fs.writeFileSync(process.env.GUARD_TRACE, JSON.stringify({ ...seen, builtins: process.moduleLoadList })) })
`)
    const nodeArgs = ['--import', pathToFileURL(tracer).href]
    const readTrace = (out, what) => {
      assert.ok(existsSync(out), `${what}: the trace was never written`)
      const trace = JSON.parse(readFileSync(out, 'utf8'))
      assert.ok(Array.isArray(trace.builtins) && trace.builtins.length > 0 && trace.builtins.every((entry) => typeof entry === 'string'), `${what}: the builtin trace is empty`)
      assert.ok(Array.isArray(trace.resolved) && trace.resolved.length > 0, `${what}: the resolve trace is empty`)
      return trace
    }
    const traced = (mode, host, input, options = {}) => {
      const out = join(tmp, `trace-${randomUUID()}.json`)
      const run = guard(mode, host, input, { ...options, env: { ...options.env, GUARD_TRACE: out }, nodeArgs })
      return { run, ...readTrace(out, `${mode} ${host}`) }
    }
    const policies = (trace) => trace.resolved.filter((url) => /-policy\.mjs$/.test(url)).map((url) => url.slice(url.lastIndexOf('/') + 1))
    const heavy = (trace) => [...trace.builtins.filter((entry) => /child_process|crypto/i.test(entry)), ...trace.resolved.filter((url) => /^node:(?:child_process|crypto)$/.test(url))]

    // The positive controls: the tracer sees node:crypto when a process loads it, and each of the
    // three gated paths loads its policy and node:child_process, so the absences below mean something.
    const control = join(tmp, 'control.mjs')
    writeFileSync(control, 'import \'node:crypto\'\n')
    const controlOut = join(tmp, 'trace-control.json')
    assert.equal(spawnSync(process.execPath, [...nodeArgs, control], { env: { ...env, GUARD_TRACE: controlOut } }).status, 0)
    assert.ok(readTrace(controlOut, 'control').builtins.includes('NativeModule crypto'), 'the tracer never showed NativeModule crypto')
    for (const host of HOSTS) {
      const gate = traced('pre', host, preCall(host, randomUUID(), `${T3[host]}delegate_task`, { task: TASK, runtimeMode: 'auto', role: 'general' }))
      silent(gate.run, `${host} traced delegate_task`)
      assert.ok(policies(gate).includes('child-policy.mjs'), `${host}: the delegate_task rule never loaded child-policy.mjs, so the trace proves nothing`)
      assert.ok(gate.builtins.includes('NativeModule child_process'), `${host}: the gated path never showed NativeModule child_process`)
      const merge = traced('pre', host, preCall(host, randomUUID(), `${T3[host]}pull_request_merge`, {}, { cwd: plain }))
      silent(merge.run, `${host} traced merge`)
      assert.ok(policies(merge).includes('hook-policy.mjs'), `${host}: the merge rule never loaded hook-policy.mjs`)
      if (host === 'codex') {
        const stdin = traced('pre', host, preCall(host, randomUUID(), 'write_stdin', { session_id: 7, chars: 'ls\n' }))
        silent(stdin.run, 'codex traced write_stdin')
        assert.ok(policies(stdin).includes('git-policy.mjs') && policies(stdin).includes('hook-policy.mjs'), 'codex: write_stdin never loaded the shell policies')
      }
      const fallback = traced('pre', host, preCall(host, randomUUID(), 'Bash', { command: ACP_FALLBACK }))
      silent(fallback.run, `${host} traced acp-mcp-call`)
      assert.ok(policies(fallback).includes('child-policy.mjs'), `${host}: a shell command naming acp-mcp-call never loaded child-policy.mjs`)
      const session = host === 'claude' ? randomUUID() : bindCodex()
      const child = traced('pre', host, preCall(host, session, 'Read', { file_path: '/repo/a' }), { env: host === 'claude' ? { T3CODE_THREAD_ID: CHILD_THREAD } : {} })
      silent(child.run, `${host} traced child Read`)
      assert.ok(policies(child).includes('child-policy.mjs'), `${host}: a child's call never loaded child-policy.mjs`)
    }
    ok('the controls hold: the tracer sees node:crypto, and a delegate_task call, a merge call, a shell command naming acp-mcp-call and a child\'s call each load their policy and node:child_process')

    const fresh = join(tmp, 'fastpath-state')
    for (const host of HOSTS) {
      const session = randomUUID()
      const edit = host === 'claude' ? ['Edit', { file_path: '/repo/a', old_string: 'a', new_string: 'b' }] : ['apply_patch', { command: '*** Begin Patch\n*** Add File: a\n+x\n*** End Patch' }]
      const calls = [
        ['Bash', { command: 'git status' }], ['Bash', { command: 'git push' }], ['Bash', { command: 'node scripts/land-merge.mjs 12 x' }], ['Bash', {}], ['Read', { file_path: '/repo/README.md' }], edit,
        [SPAWNS[host][0], { prompt: 'x' }], [QUESTIONS[host][0], { questions: [] }], [RESOURCES[host][0], {}],
        [`${T3[host]}read_issue`, { number: 1 }], [`${T3[host]}t3_thread_send`, {}], [`${T3[host]}delegate_task_2`, {}], ['mcp__claude_ai_Context7__query-docs', {}],
      ]
      for (const [toolName, toolInput] of calls) {
        const trace = traced('pre', host, preCall(host, session, toolName, toolInput), { env: { FLOW_STATE_DIR: fresh } })
        silent(trace.run, `${host} ${toolName}`)
        assert.deepEqual(policies(trace), [], `${host} ${toolName}: an ordinary call loaded a policy module`)
        assert.deepEqual(heavy(trace), [], `${host} ${toolName}: an ordinary call loaded node:child_process or node:crypto`)
        assert.equal(trace.existsSync, host === 'codex' ? 1 : 0, `${host} ${toolName}: the ordinary path made ${trace.existsSync} existsSync calls`)
      }
      ok(`${host}: ${calls.length} ordinary calls outside a child load no policy module, no node:child_process and no node:crypto, after ${host === 'codex' ? 'one existsSync' : 'an env read and no existsSync'}`)
    }
    for (const prompt of ['Run the prep scouts for issue 12.', 'Explain what <flow-child> means in flow.', `${BANNER}Summarise the README.`]) {
      const trace = traced('prompt', 'codex', promptCall(randomUUID(), prompt), { env: { FLOW_STATE_DIR: fresh } })
      silent(trace.run, `codex prompt ${prompt}`)
      assert.deepEqual([...policies(trace), ...heavy(trace)], [], 'an unmarked prompt loaded a policy module or a heavy builtin')
      assert.equal(trace.existsSync, 0, 'an unmarked prompt touched the index')
    }
    const bind = traced('prompt', 'codex', promptCall(randomUUID(), TASK), { env: { FLOW_STATE_DIR: join(tmp, 'fastpath-bind-state') } })
    assert.equal(context(bind.run, 'a traced bind'), CHILD_CONTEXT)
    assert.deepEqual([...policies(bind), ...heavy(bind)], [], 'a bind loaded a policy module or a heavy builtin')
    assert.equal(existsSync(fresh), false, 'an ordinary session wrote state')
    ok('a Codex prompt without the marker alone on line 1 loads nothing and touches no file, a bind loads no policy and no node:crypto, and no ordinary call writes state')

    for (const host of HOSTS) {
      for (const body of ['', '{', 'null', '[]', '"text"', '{"session_id":', '7']) {
        silent(guard('pre', host, body, { env: { FLOW_STATE_DIR: fresh } }), `${host} pre unreadable ${JSON.stringify(body)}`)
      }
      silent(guard('pre', host, { session_id: randomUUID() }, { env: { FLOW_STATE_DIR: fresh } }), `${host} pre with no tool`)
    }
    for (const body of ['', '{', 'null', '[]', '"text"', '{"prompt":', JSON.stringify({ session_id: randomUUID(), prompt: 7 }), JSON.stringify({ session_id: randomUUID() })]) {
      silent(guard('prompt', 'codex', body, { env: { FLOW_STATE_DIR: fresh } }), `codex prompt unreadable ${JSON.stringify(body)}`)
    }
    for (const body of ['', '{', 'null', '[]', '"text"']) {
      denied(guard('pre', 'claude', body, { env: { T3CODE_THREAD_ID: CHILD_THREAD } }), /^flow child: the tool call could not be read/, `claude child unreadable ${JSON.stringify(body)}`)
    }
    assert.equal(existsSync(fresh), false, 'an unreadable body wrote state')
    ok('a body the guard cannot read gets no answer outside a child on either host, and is denied in a Claude child, whose role does not come from the body')

    for (const args of [['pre', 'agy'], ['pre'], ['stop', 'claude'], []]) {
      const run = spawnSync(process.execPath, [GUARD, ...args], { input: JSON.stringify(preCall('claude', randomUUID(), 'Bash', { command: 'git push' })), encoding: 'utf8', env: { ...env, T3CODE_THREAD_ID: CHILD_THREAD } })
      assert.equal(run.status, 0, `child-guard ${args.join(' ')} exited ${run.status}`)
      assert.equal(run.stdout, '', `child-guard ${args.join(' ')} answered`)
      assert.match(run.stderr, /^child-guard: expected /, `child-guard ${args.join(' ')} said nothing on stderr`)
    }
    ok('an unknown mode or host exits 0 with a stderr diagnostic and no answer')
  }

  section('the shell reader, asked directly')
  {
    const policy = await import(pathToFileURL(join(ROOT, 'lib', 'child-policy.mjs')).href)
    const shell = {
      claude: (command) => ({ host: 'claude', toolName: 'Bash', toolInput: { command } }),
      codex: (command) => ({ host: 'codex', toolName: 'Bash', toolInput: { command } }),
      antigravity: (command) => ({ host: 'antigravity', toolName: 'run_command', toolInput: { CommandLine: command } }),
    }
    const reads = (refused, allowed) => {
      for (const [host, call] of Object.entries(shell)) {
        for (const [command, pattern] of refused) assert.match(policy.childCallProblem(call(command)) ?? 'allowed', pattern, `${host} ${command}`)
        for (const command of allowed) assert.equal(policy.childCallProblem(call(command)), null, `${host} ${command}`)
      }
    }
    const each = (pattern, commands) => commands.map((command) => [command, pattern])

    reads([...SHELL_DENIED, ...each(PUSH, [
      'git -C /r push', 'cd /r && git push --force-with-lease', 'bash -c "git push"', '\\git push', '/usr/bin/git -c x=y push', 'git --git-dir /r/.git push',
      'git --no-pager push', 'git -C /r -c a=b --work-tree=/r push origin HEAD',
    ])], [...SHELL_ALLOWED, ...ACCEPTED_GAPS, 'git log --grep push', 'git stash', 'git -C /r commit -m x -- a.txt', 'git config --get remote.pushDefault', 'git -C push status', 'git'])
    ok('git push is denied past git\'s own options, behind a cd, in a shell string and by path; every other git call runs')

    reads(each(MODEL, [
      'X=1 codex', '\\codex exec', 'env X=1 codex', 'env -i PATH=/bin codex', 'exec codex', 'nohup codex exec x', 'timeout 5 codex', 'timeout -s KILL 5m claude -p x',
      'nice -n 5 codex', 'xargs -n1 codex < list', 'npx codex', 'npx -y @openai/codex@latest exec x', 'bunx codex', 'pnpx codex', 'npm exec codex', 'npm x codex',
      'npm exec -- codex', 'npx -c codex', 'sh -c \'claude -p x\'', 'bash -c "codex exec"', 'zsh -c "codex exec"', 'bash -lc codex', 'eval "codex exec"',
      'ls && codex exec x', 'ls | codex', 'ls\ncodex', 'builtin codex', 'env -S codex\\ exec', '/usr/local/bin/agy chat', 'env agy', 'timeout 60 antigravity acp',
      't3 acp-mcp-call orchestrator_capabilities \'{}\'', '/home/u/.t3/runtime/versions/0.1.13/t3 acp-mcp-call delegate_task -', 'node cli.js /opt/t3/acp-mcp-call x',
      'grep -rn acp-mcp-call docs',
    ]), ['which codex', 'ls dir/codex', 'echo codex', 'cat codex.md', 'grep -r claude .', 'echo "$(which codex)"', 'git log --grep codex', 'command -v codex', 'command -pv claude',
      'which agy', 'cat antigravity.md', 'echo "acp-mcp-call"', 'ls acp-mcp-call.cmd'])
    ok('claude, codex, agy and antigravity are denied in command position, behind env, exec, nohup, timeout, nice, xargs, builtin, npx, bunx, pnpx, npm exec and a shell, and in a string a shell or eval runs; acp-mcp-call is denied as a bare argument too; naming one as an argument, or in quotes, runs')

    reads(each(MODEL, [
      'npx -y @anthropic-ai/claude-code -p x', 'npx @anthropic-ai/claude-code@latest', 'npx --yes @anthropic-ai/claude-code@2.1.309 -p x', 'npm exec @anthropic-ai/claude-code',
      'npm exec -- @anthropic-ai/claude-code -p x', 'npm x -y @anthropic-ai/claude-code', 'bunx @anthropic-ai/claude-code', 'pnpx @anthropic-ai/claude-code',
      'pnpm dlx @anthropic-ai/claude-code -p x', 'pnpm exec claude -p x', 'pnpm exec codex exec x', 'pnpm dlx @openai/codex@latest exec x', 'pnpm dlx codex@latest',
      'yarn dlx @openai/codex exec x', 'yarn dlx @anthropic-ai/claude-code', 'yarn dlx claude', 'npx @google/gemini-cli', 'npx -y @google/gemini-cli@latest -p x',
      'pnpm dlx @google/gemini-cli', 'yarn dlx @google/gemini-cli -p x', 'bunx @google/gemini-cli', 'npm exec @google/gemini-cli', 'gemini -p x', 'npx gemini', 'env X=1 gemini',
      'timeout 60 gemini -p x', '/usr/local/bin/gemini', 'npx -p @anthropic-ai/claude-code claude -p x', 'yarn dlx -p @google/gemini-cli gemini', 'pnpm dlx --package @openai/codex codex exec x',
      'env X=1 npx -y @anthropic-ai/claude-code', '(pnpm dlx @anthropic-ai/claude-code)', 'npm --silent exec @openai/codex', 'npm --prefix /tmp exec codex', 'npm --loglevel=error x @anthropic-ai/claude-code', 'pnpm -C /r dlx @openai/codex', 'yarn --cwd /r dlx claude', 'bash -c "yarn dlx @openai/codex"', 'cd /r && pnpm exec codex',
    ]), [
      'pnpm install', 'pnpm exec eslint .', 'pnpm dlx create-vite@latest app', 'yarn dlx prettier --check .', 'yarn add @openai/codex', 'pnpm add @anthropic-ai/claude-code',
      'npm install -g @google/gemini-cli', 'npm view @anthropic-ai/claude-code version', 'npx -y @anthropic-ai/sdk', 'npx @google/gemini-cli-core', 'pnpm why codex', 'yarn why claude',
      'which gemini', 'cat gemini.md', 'ls ~/.gemini/config', 'pnpm exec', 'yarn dlx', 'pnpm', 'yarn', 'npm --silent install', 'npm --prefix /tmp run build', 'pnpm -C /r install @openai/codex',
    ])
    for (const host of ['claude', 'codex', 'antigravity']) {
      for (const [command, cli] of [['npx -y @anthropic-ai/claude-code@latest -p x', 'claude'], ['pnpm dlx @openai/codex@0.173.0', 'codex'], ['yarn dlx @google/gemini-cli', 'gemini']]) {
        assert.ok(policy.childCallProblem(shell[host](command))?.includes(`\`${cli}\` reaches a model`), `${host}: the denial of ${command} does not name ${cli}`)
      }
    }
    ok('a model CLI behind a package runner is denied by its package name: @anthropic-ai/claude-code, @openai/codex and @google/gemini-cli, with any @version, behind npx, npm exec, bunx, pnpx, pnpm dlx, pnpm exec and yarn dlx, global options ahead of the verb included; gemini is a model CLI; a runner that runs another package, and an install of one of these, runs')

    reads([
      ['sudo codex exec x', MODEL], ['sudo -u root -- git push', PUSH], ['sudo -E X=1 claude -p x', MODEL], ['command codex', MODEL], ['command -p git push', PUSH],
      ['time -p codex', MODEL], ['/usr/bin/time -f %e -o t.log codex', MODEL], ['stdbuf -oL -e 0 codex exec x', MODEL], ['builtin command git push', PUSH],
      ['builtin exec gh pr create', GH], ['env -S git\\ push', PUSH], ['nice -n 5 timeout 9 env git push', PUSH], ['xargs -I {} git push', PUSH],
    ], ['command -v codex', 'command -V git', 'command -pv claude', 'sudo -l', 'time -p ls', 'stdbuf -oL git log', 'builtin cd /tmp', 'env', 'nohup'])
    ok('sudo, command, builtin, time, stdbuf, env (-S included), nice, timeout and xargs are followed, chained, to the command they run; command -v is a lookup')

    reads([
      ['(git push origin HEAD)', PUSH], ['( git push )', PUSH], ['{ git push; }', PUSH], ['if git push; then :; fi', PUSH], ['while codex exec x; do :; done', MODEL],
      ['until git push; do :; done', PUSH], ['if :; then git push; else :; fi', PUSH], ['if :; then :; else git push; fi', PUSH], ['if :; then :; elif git push; then :; fi', PUSH],
      ['for x in a; do git push; done', PUSH], ['! git push', PUSH], ['watch git push', PUSH], ['watch -n 5 git push', PUSH], ['eval git push', PUSH], ['setsid git push', PUSH], ['setsid -f git push', PUSH], ['coproc git push', PUSH],
      ['find . -exec git push \\;', PUSH], ['find . -execdir codex exec x +', MODEL], ['find . -ok git push \\;', PUSH], ['find . -okdir git push {} +', PUSH],
      ['find . -exec env git push \\;', PUSH], ['nice find . -exec git push \\;', PUSH],
    ], [
      'if test -f x; then cat x; fi', '(cd /tmp && ls)', '(git status)', '( git log -1 )', '{ ls; }', "find . -name '*.mjs' -exec grep -l stateDir {} +", 'find . -exec echo {} \\;',
      'watch -n1 ls', 'watch -n 1 git status', 'eval ls', 'while read x; do echo $x; done', '! test -f x', 'echo if then git push',
    ])
    ok('the command word is read past if, then, else, elif, do, while, until, !, a group\'s ( or { and watch and eval, and into the command after find -exec, -execdir, -ok or -okdir')

    reads([
      ...each(PUSH, [
        'git -C "$WT" push', "git -C '/r' push origin HEAD", 'git -c "user.name=x" push', 'git --git-dir "/r/.git" push', 'git -C"$WT" push', 'env -C "/r" git push',
        'sudo -u "root" git push', '> "/tmp/o" git push', '>"/tmp/o" git push', 'env "X=1" git push', 'X="a b" git push',
      ]),
      ['timeout "5" codex exec x', MODEL], ['nice -n "5" claude -p x', MODEL], ['2> "/tmp/e" gh pr create --fill', GH], ['gh pr -R "o/r" create --fill', GH],
      ['gh --repo "o/r" issue close 4', GH], ['gh api --method="DELETE" repos/o/r', GH], ['gh "pr" create', GH],
    ], [
      'gh -R "o/r" issue view 57', 'gh pr -R "o/r" view 3', 'gh api -X "GET" repos/o/r', "gh api --method='get' repos/o/r", 'git -C "$WT" status',
      'git -c "user.name=x" commit -m "push it" -- a.txt', 'git -C "$WT" log --grep "push"', 'echo "x" > "/tmp/push"', 'timeout "5" ls codex',
    ])
    for (const host of ['claude', 'codex', 'antigravity']) {
      const reason = policy.childCallProblem(shell[host]('gh "pr" "create" --fill'))
      assert.ok(reason.includes('`gh pr create`') && !reason.includes('\0'), `${host}: a quoted gh word is echoed as ${JSON.stringify(reason.slice(0, 80))}`)
    }
    ok('a quoted word keeps its place: git, gh, env, sudo, timeout and nice are read past a quoted option value, a quoted redirect target and a quoted assignment, and a quoted GET is a GET')

    reads([
      ...each(PUSH, ['git push>log', 'git push 2>&1', 'git push 2>/dev/null', 'git push &>log', 'git push>log 2>&1', 'git push> log', 'git push >>log', '>log git push', '2>e <in git push', 'git push<in']),
      ['claude>out', MODEL], ['codex exec x 2>err', MODEL], ['codex>out exec x', MODEL], ['gh pr create>out', GH], ['gh pr>out create', GH],
    ], ['git status>log', 'ls 2>/dev/null', 'echo push>git', 'git log > push', 'git log >push', 'gh pr view 3>out', 'echo codex>claude'])
    ok('a redirection goes with its target, attached or apart, and leaves the word it is attached to')

    reads([
      ['case x in x) git push;; esac', PUSH], ['case "$1" in a|b) git push ;; esac', PUSH], ['case $x in\n  go) codex exec x ;;\n  *) ls ;;\nesac', MODEL],
      ['case x in (x) gh pr create;; esac', GH], ['case x in a) ls;; *) git push;; esac', PUSH], ['case x in\n  x)\n    git push\n    ;;\nesac', PUSH],
      ['case "a b" in "a b") git push;; esac', PUSH],
    ], ['case x in x) git status;; esac', 'case "$1" in\n  a) ls ;;\n  *) echo push ;;\nesac', 'case x in push) git status;; esac', 'esac'])
    ok('a case statement\'s branches are read: the `case ... in` head, a `pattern)` word ahead of a command, and esac are stepped over')

    reads([
      ['FOO+=x git push', PUSH], ['env X+=x git push', PUSH], ['FOO+=x gh pr create', GH], ['FOO+=x codex exec', MODEL], ['A=1 B+=2 git push origin HEAD', PUSH],
      ['X+="a b" git push', PUSH], ['env "X+=1" codex exec x', MODEL], ['FOO+=x node scripts/land-merge.mjs 12 x', EXECUTOR_RUN],
    ], ['FOO+=x git status', 'PATH+=:/opt/bin ls', 'echo FOO+=x git push', 'FOO+=x gh pr view 3'])
    ok('a `name+=value` assignment ahead of a command is stepped over like `name=value`, bare, quoted and behind env')

    reads([
      ['(bash -c "git push")', PUSH], ['(gh pr merge 12)', GH], ['(cd x && git push)', PUSH], ['(env -S "git push")', PUSH], ['(eval "codex exec x")', MODEL],
      ['( bash -lc "gh pr create --fill" )', GH], ['(sh -c \'claude -p x\') 2>&1', MODEL], ["(bash <<'S'\ngit push\nS\n)", PUSH], ['if (bash -c "git push"); then :; fi', PUSH],
      ['(FOO+=x git push)', PUSH], ['(cd /r; (bash -c "git push"))', PUSH], ['(/bin/bash -c "git push")', PUSH], ['(/usr/bin/env -S "codex exec")', MODEL],
      ['( (git push) )', PUSH], ['( ( codex exec x ) )', MODEL], ['(git push >log)', PUSH], ['( (gh pr create --fill) ) 2>&1', GH], ['( (node scripts/land-merge.mjs 1 x) )', EXECUTOR_RUN],
    ], ['(bash -c "git status")', '(env -S "git status")', '(eval "ls")', '(cd /r && bash -c "gh pr view 3")', '(echo "bash -c git push")', '( (git status) )', '( (gh pr view 3) )'])
    ok('a subshell\'s parentheses hide nothing: the command after `(` is read, and a string a shell, eval or `env -S` runs inside one is read as a command')

    reads(each(EXECUTOR_RUN, [
      `node ${EXECUTOR} 12 ${SHA}`, `node "${EXECUTOR}" 12 ${SHA}`, `node plugins/flow/scripts/land-merge.mjs 12 ${SHA}`, 'node /x/evidence-push.mjs --pr 3 a.png',
      'node "$FLOW/scripts/issue-claim.mjs" 57', 'node ./lint-actions.mjs --apply', 'plugins/flow/scripts/land-merge.mjs 12 x', './lint-actions.mjs',
      'env X=1 node scripts/land-merge.mjs 1 x', 'timeout 600 node scripts/issue-claim.mjs 57', "bash -lc 'node scripts/land-merge.mjs 1 x'", 'cd /r && node scripts/evidence-push.mjs',
      'bun scripts/evidence-push.mjs', 'node --no-warnings scripts/land-merge.mjs 1 x',
    ]), [
      'cat plugins/flow/scripts/land-merge.mjs', 'git diff -- plugins/flow/scripts/issue-claim.mjs', 'git commit -m x -- plugins/flow/scripts/lint-actions.mjs plugins/flow/scripts/evidence-push.mjs',
      'node test/flow/smoke-land-merge.mjs', 'node plugins/flow/scripts/review-check.mjs --base a --head b --result r', 'grep -n merge scripts/land-merge.mjs',
      'node scripts/chain-ledger.mjs', 'node -e "console.log(\'land-merge.mjs\')"', 'wc -l plugins/flow/scripts/*.mjs',
    ])
    ok('land-merge, evidence-push, issue-claim and lint-actions are denied when a child runs them, by path or through node, quoted or not; reading, diffing and committing those files runs')

    reads(each(EXECUTOR_RUN, [
      'node scripts/lint-actions.mjs remove-worktree /r /r/.flow-worktrees/x', 'node scripts/lint-actions.mjs delete-branch /r feat/x', 'node scripts/lint-actions.mjs delete-remote-branch /r feat/x --expect abc',
      'node scripts/lint-actions.mjs relabel /r 5 --from none --to ready-for-agent --seen t --reason r', 'node scripts/lint-actions.mjs',
      'node plugins/flow/scripts/codex-trust.mjs --write --expect abc', 'node "$FLOW/scripts/codex-trust.mjs" "--write" --expect abc', 'plugins/flow/scripts/codex-trust.mjs --write --expect abc',
      'node plugins/flow/scripts/install-agy.mjs', 'node plugins/flow/scripts/install-agy.mjs --ref abc', 'node scripts/install-agy.mjs --ref abc --plugins-json ~/.t3/agy/config/plugins.json',
      'node scripts/lint-actions.mjs survey /r && node scripts/lint-actions.mjs delete-branch /r x',
    ]), [
      'node scripts/lint-actions.mjs survey /r', 'node "$FLOW/scripts/lint-actions.mjs" survey "$PWD"', 'node scripts/lint-actions.mjs "survey" /r > survey.json', '(node scripts/lint-actions.mjs survey /r)',
      'node plugins/flow/scripts/codex-trust.mjs', 'node plugins/flow/scripts/codex-trust.mjs 2>/dev/null', 'CODEX_HOME=/x node scripts/codex-trust.mjs',
      'node scripts/install-agy.mjs --dry-run', 'node scripts/install-agy.mjs --ref abc --dry-run', 'cat plugins/flow/scripts/codex-trust.mjs', 'git diff -- plugins/flow/scripts/install-agy.mjs',
    ])
    for (const host of ['claude', 'codex', 'antigravity']) {
      const reason = policy.childCallProblem(shell[host]('node scripts/install-agy.mjs --ref abc'))
      assert.ok(/lint-actions\.mjs survey/.test(reason) && /codex-trust\.mjs/.test(reason) && /--dry-run/.test(reason), `${host}: the executor denial does not name the read-only runs: ${reason}`)
    }
    ok('an executor\'s read-only run is a child\'s to make: lint-actions survey, a plain codex-trust listing and install-agy --dry-run run, and every other verb of those, codex-trust --write and a real install are denied')

    reads(each(PUSH, [
      'bash -o errexit -c "git push"', 'bash -euo pipefail -c "git push"', 'bash +o posix -c "git push"', 'bash -O extglob -c "git push"', 'sh -e -o pipefail -c "git push"',
      'bash -o errexit -o pipefail -lc "git push"', "bash -o errexit <<'S'\ngit push\nS", 'env -S "git push"', 'env -iS "git push"', 'env --split-string="git push"',
      'env --split-string "git push"', '/usr/bin/env -u X -S "git push origin HEAD"', 'env -S"git push"',
    ]), ['bash -o errexit -c "git status"', 'env -S "git status"', 'env FOO="git push" ls', 'bash -o errexit script.sh "git push"', 'bash -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o -o x'])
    ok('a shell\'s valued options (-o, +o, -O, and a cluster ending in o) do not hide its -c string, and env -S\'s string is read as a command')

    reads([
      ...each(MODEL, [
        'env --split-string=codex exec x', 'env -Scodex exec x', 'env -iSclaude -p x', 'env -vScodex', 'env -u X -Scodex exec x', '(env -Scodex exec x)', '/usr/bin/env -Scodex\\ exec',
        'env -i --split-string=agy chat', 'cd /r && env -Scodex exec x', 'env -Senv codex', 'env -Senv -Scodex exec x', 'env -Stimeout 5 codex exec x', 'X=1 env -Scodex exec',
      ]),
      ...each(PUSH, ['env -Sgit push', 'env --split-string=git push origin HEAD', 'env -Sgit -C /r push', 'env -uSSH_AUTH_SOCK git push', 'env -uS git push', 'env -C /r -iSgit push']),
      ['env -Sgh pr create --fill', GH], ['env --split-string=gh pr merge 12', GH], ['env -Snode scripts/land-merge.mjs 1 x', EXECUTOR_RUN],
    ], ['env -Sgit status', 'env --split-string=ls -la', 'env -uSSH_AUTH_SOCK git status', 'env -Secho codex', 'env -Sgh pr view 3', 'env -Snode scripts/lint-actions.mjs survey /r', 'printenv -Scodex', 'env -S'])
    ok('the string env splits is read as a command when it is the inline value of -S, a cluster ending in S or --split-string=, and -u\'s own inline value is not one')

    reads(each(GH, [
      'gh auth status --show-token', 'gh auth status -t', 'gh auth status -ht github.com', 'gh auth --show-token=true status', 'gh --show-token=true auth status', 'gh -t auth status',
      'gh -R o/r pr merge 3', 'gh issue comment 4 --body x', 'gh release create v1', 'gh repo delete o/r --yes', 'gh pr checkout 3', 'gh secret set TOKEN', 'gh variable set X',
      'gh run rerun 12', 'gh run cancel 12', 'gh workflow run ci.yml', 'gh label create bug', 'gh auth token', 'gh co 3', 'gh', 'gh pr "view" 3',
      'gh api --method=PATCH repos/o/r', 'gh api --method DELETE repos/o/r', 'gh api repos/o/r/issues -f title=x', 'gh api graphql -F n=1', 'gh api repos/o/r --input body.json',
      'gh api repos/o/r --raw-field=a=b', 'gh api -X "POST" repos/o/r',
    ]), [
      'gh pr checks 3', 'gh pr diff 3', 'gh issue view 4 --comments', 'gh run view 12 --log', 'gh workflow list', 'gh release list', 'gh repo view o/r', 'gh label list',
      'gh gist list', 'gh search prs --author x', 'gh --version', 'gh -R o/r pr view 3', 'gh api repos/x', 'gh api -X GET repos/o/r', 'gh api --method get repos/o/r',
      'gh api "repos/o/r/pulls?per_page=1&page=2"',
    ])
    reads(each(/^flow child \(gh api separate flags\)/, ['gh api -iXDELETE repos/o/r', 'gh api -if title=x repos/o/r/issues', 'gh api -XPOST repos/o/r', 'gh api -XGET repos/o/r', 'gh api repos/o/r -iFx=1']),
      ['gh api -i repos/o/r', 'gh api -X GET -i repos/o/r', 'gh api --paginate repos/o/r/pulls', 'gh api -H "Accept: x" repos/o/r'])
    ok('gh runs its read verbs, a GET gh api with its short flags apart, gh auth status as exactly those words, and gh --version; every other gh call is denied')

    // The Antigravity table asked directly, its names no payload has shown yet included. agy-guard.mjs
    // and the live agy payloads are smoke-agy.mjs's.
    const agy = (toolName, toolInput = {}) => policy.childCallProblem({ host: 'antigravity', toolName, toolInput })
    for (const name of ['invoke_subagent', 'define_subagent', 'manage_subagents', 'send_message', 'run_workflow', 'swarm', 'schedule', 'browser_subagent', 'browser_agent', 'browser_start_agent']) {
      assert.match(agy(name) ?? 'allowed', /\(no spawns\)/, name)
    }
    for (const name of ['ask_question', 'send_to_user', 'notify_user']) assert.match(agy(name) ?? 'allowed', /\(no human questions\)/, name)
    for (const name of ['list_resources', 'list_resource_templates', 'read_resource', 'call_mcp_tool']) assert.match(agy(name) ?? 'allowed', /\(MCP resources\)/, name)
    for (const name of ['browser_navigate', 'browser_click', 'read_browser_page']) assert.equal(agy(name), null, name)
    for (const [name, input] of [
      ['manage_task', { Action: 'send_input', TaskId: 't', Input: 'git push\n' }], ['manage_task', { Action: 'send_input', TaskId: 't', Text: 'git push\n' }],
      ['manage_task', { Action: 'send_input', TaskId: 't', CommandLine: 'git push' }], ['send_command_input', { CommandId: 'c', Input: 'git push\n' }],
    ]) assert.match(agy(name, input) ?? 'allowed', PUSH, `${name} ${JSON.stringify(input)}`)
    for (const [name, input] of [['manage_task', { Action: 'send_input', TaskId: 't' }], ['manage_task', { Action: 'send_input', Input: 7 }], ['send_command_input', {}]]) {
      assert.match(agy(name, input) ?? 'allowed', /\(shell\)/, `${name} ${JSON.stringify(input)}`)
    }
    for (const input of [{ Action: 'list' }, { Action: 'status', TaskId: 't' }, { Action: 'kill', TaskId: 't' }, { Action: 'send_input', TaskId: 't', Input: 'y\n' }, {}]) {
      assert.equal(agy('manage_task', input), null, JSON.stringify(input))
    }
    for (const tool of T3_READS) assert.equal(agy(`mcp_t3-code_${tool}`), null, tool)
    for (const name of ['mcp_t3-code_delegate_task', 'mcp_t3-code_pull_request_merge', 'mcp_other_tool', 'mcp__t3-code__read_issue']) assert.match(agy(name) ?? 'allowed', /\(MCP allowlist\)/, name)
    assert.match(agy('run_command', { command: 'git push' }) ?? 'allowed', /\(shell\)/)
    for (const name of ['view_file', 'write_to_file', 'Bash']) assert.equal(agy(name, { command: 'git push' }), null, name)
    assert.throws(() => policy.childCallProblem({ host: 'cursor', toolName: 'Bash', toolInput: {} }), /unknown host/)
    ok('the antigravity table denies its spawn, question and resource tools and every mcp_ tool but T3\'s six reads, reads run_command\'s CommandLine and the input manage_task or send_command_input sends a task, and an unknown host throws')
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log(`\nchild guard: ALL PASS (${checks} checks)`)
