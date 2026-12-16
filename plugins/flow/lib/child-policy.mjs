// Child policy: what flow decides about a delegated child's tool calls and about a parent's
// delegate_task call, with no hook event names and no wire shapes. An adapter in hooks/scripts/
// reads the call, asks here, and prints the answer in its host's shape. lib/child-index.mjs says
// which session is a child, and an adapter loads this module only once that is known or the call
// is T3's delegate_task.
//
//   childCallProblem      the hold on a delegated child. A child does its work itself, so it is
//                         denied every tool that starts another agent, every question to the
//                         human, a tool that runs a command in the background, every MCP tool
//                         off a short allowlist of reads, the unprefixed tools that reach an MCP
//                         server another way, and through the shell `git push`, any gh but its
//                         reads, the CLIs that reach a model or T3's tools, and a run of one of
//                         flow's own executors that pushes, merges or changes GitHub state or
//                         a host's flow install. Every other call is allowed.
//   delegateTaskProblem   the parent rule, on every delegate_task call in every session.
//                         - runtimeMode is named and is never `inherit`: a child that inherits
//                           copies its parent's mode, full access included.
//                         - Every Antigravity subscription needs full-access. Check the registered
//                           driver because callers can choose model names and instance labels.
//                         - role is named and is `general`: for any other role T3 puts
//                           "Act as the <role> sub-agent for this task." and an empty line ahead
//                           of the task (taskPrompt, T3 0.1.13), which moves the marker off line 1.
//                           A call that leaves role out gets whatever T3's default is, so it is
//                           refused too.
//                         - line 1 of the task is CHILD_MARKER alone. It is required on every
//                           target, so the Codex hold never depends on the orchestrator knowing
//                           which instance is Codex. A Claude or Antigravity child ignores the line.
//   acpCallProblem        every session's shell: T3's `acp-mcp-call` fallback aimed at
//                         delegate_task or pull_request_merge is refused, because the parent rule
//                         and the merge rule read the MCP tool's call and cannot read a shell
//                         string's JSON. The tool is the word right after `acp-mcp-call`, so a
//                         search that names both words (`rg -e acp-mcp-call -e delegate_task`)
//                         runs.
//   resolveMcpCall        a parent on Antigravity: `call_mcp_tool` with Antigravity's standard
//                         `ServerName` + `ToolName` + `Arguments` envelope is unpacked so T3's
//                         `delegate_task`, `pull_request_merge` and `tool_call` run through the
//                         same rules as direct MCP calls instead of being blanket-denied when
//                         Antigravity lazy-loads T3's MCP tools. A non-T3 server or another T3
//                         tool runs. An unrecognized or ambiguous envelope (missing/empty/non-string
//                         ServerName or ToolName, conflicting server keys, non-object input) falls
//                         back to refusing any payload that names either guarded tool unless its
//                         server keys prove it is not T3's.
//   resolveT3ToolCall     unpacks T3's deferred-tool dispatcher (`tool_call`, `{ name, arguments }`)
//                         so `delegate_task` and `pull_request_merge` behind `tool_call` get the
//                         same checks, and unreadable or nested `tool_call` payloads fail closed.
//   shellText             the text a call hands a shell, so an adapter can put it through every
//                         shell rule: the shell tool's command, and input written to a shell that
//                         is already running (Codex `write_stdin`, Antigravity `manage_task` with
//                         Action `send_input`, and `send_command_input`).
//
// Tool names differ by host and are matched exactly, from HOSTS below. Live hook payloads are in
// test/flow/fixtures/cp0/: Claude's and Codex's in pretooluse-tool-names.json, and Antigravity's
// run_command, invoke_subagent, ask_question and `mcp_t3-code_` names in
// agy-pretooluse-cases.json. Codex 0.173.0 hands its spawn to the hook as
// `collaborationspawn_agent` with an encrypted message, so a spawn is matched by name and never by
// content. No payload has shown these yet, so each is a name its CLI ships and may be spelled
// otherwise in a hook: Antigravity's define_subagent, manage_subagents, send_message,
// run_workflow, swarm, schedule, browser_subagent, send_to_user, notify_user, its three resource
// tools, call_mcp_tool, manage_task and send_command_input, and Codex's unprefixed multi-agent
// tools and write_stdin. Codex's agent tools are matched by suffix for that reason: the one live
// name joins a namespace to the tool with nothing between, and another may use `.` or `__`.
//
// The hold is a guardrail for a confused or prompt-injected child, at the posture native seats
// run under, not a sandbox. It reads tool names and the plain forms of a shell command, as the
// shell rules below say. Raw network egress and a same-user process are out of its reach.

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { CHILD_MARKER, t3Tool, t3ToolName, taskIsMarked } from './child-index.mjs'
import { segments } from './hook-policy.mjs'

const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
// Text from the call that is echoed back in a reason is capped, so the answer stays small.
const quote = (text) => JSON.stringify(String(text).slice(0, 200))
const oneOf = (...names) => {
  const set = new Set(names)
  return (name) => set.has(name)
}

const T3_READS = ['read_issue', 'list_issues', 'pull_request_read', 'pull_request_list', 'read_pull_request_guide', 'ci_logs']
const CONTEXT7 = ['mcp__claude_ai_Context7__resolve-library-id', 'mcp__claude_ai_Context7__query-docs']

const CODEX_AGENTS = ['spawn_agent', 'spawn_agents_on_csv', 'send_input', 'resume_agent', 'wait_agent', 'close_agent', 'followup_task', 'send_message']
const AGY_AGENTS = oneOf('invoke_subagent', 'define_subagent', 'manage_subagents', 'send_message', 'run_workflow', 'swarm', 'schedule')

// Per host: the prefix every MCP tool name carries, the allowlisted MCP tools that are not T3's,
// the tools that start or drive another agent, the tools that ask the human, the tools that run a
// command in the background where no shell rule reads it, the unprefixed tools that reach an MCP
// server, and the text a call hands a shell. `shell` answers undefined for a call that hands a
// shell nothing and null for one whose text is missing. Codex's write_stdin polls with no chars,
// so a missing `chars` there is empty text. Antigravity's manage_task writes to a shell only for
// one Action, so arguments that cannot be read are text that is missing.
const HOSTS = {
  claude: {
    mcp: 'mcp__',
    docs: CONTEXT7,
    spawns: oneOf('Agent', 'Task', 'Workflow', 'SendMessage', 'CronCreate', 'RemoteTrigger', 'ScheduleWakeup'),
    questions: oneOf('AskUserQuestion'),
    background: oneOf('Monitor'),
    resources: oneOf('ListMcpResourcesTool', 'ReadMcpResourceTool', 'ReadMcpResourceDirTool'),
    shell: (name, input) => (name === 'Bash' ? input.command ?? null : undefined),
  },
  codex: {
    mcp: 'mcp__',
    docs: [],
    spawns: (name) => name.startsWith('collaboration') || CODEX_AGENTS.some((agent) => name.endsWith(agent)),
    questions: oneOf('request_user_input', 'request_user_input_async'),
    background: oneOf(),
    resources: oneOf('list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'),
    shell: (name, input) => (name === 'Bash' ? input.command ?? null : name.endsWith('write_stdin') ? input.chars ?? '' : undefined),
  },
  antigravity: {
    mcp: 'mcp_',
    docs: [],
    spawns: (name) => AGY_AGENTS(name) || /^browser_.*agent/.test(name),
    questions: oneOf('ask_question', 'send_to_user', 'notify_user'),
    background: oneOf(),
    resources: oneOf('list_resources', 'list_resource_templates', 'read_resource', 'call_mcp_tool'),
    shell: (name, input, readable) => {
      if (name === 'run_command') return input.CommandLine ?? null
      if (name === 'send_command_input' || (name === 'manage_task' && (!readable || input.Action === 'send_input'))) return input.Input ?? input.Text ?? input.CommandLine ?? null
      return undefined
    },
  },
}

export function shellText(host, toolName, toolInput) {
  const readable = plainObject(toolInput)
  const text = HOSTS[host].shell(toolName, readable ? toolInput : {}, readable)
  if (text === undefined) return undefined
  return readable && typeof text === 'string' ? text : null
}

export function childCallProblem({ host, toolName, toolInput }) {
  const rules = HOSTS[host]
  if (!rules) throw new Error(`childCallProblem: unknown host ${quote(host)}`)
  if (typeof toolName !== 'string') return 'flow child: the tool call could not be read, so it is denied.'
  if (rules.spawns(toolName)) {
    return `flow child (no spawns): ${quote(toolName)} starts or drives another agent, and a delegated child does its work itself, in this session.`
  }
  if (rules.questions(toolName)) {
    return `flow child (no human questions): ${quote(toolName)} asks the human, and a delegated child never does. Report the missing input and the unfinished work in your final message.`
  }
  if (rules.background(toolName)) {
    return `flow child (foreground only): ${quote(toolName)} runs a command in the background, where the shell rules never read it, and a delegated child runs every command in the foreground and waits for it.`
  }
  if (toolName.startsWith(rules.mcp)) {
    if (rules.docs.includes(toolName) || T3_READS.includes(t3Tool(host, toolName))) return null
    const docs = rules.docs.length > 0 ? 'Context7\'s resolve-library-id and query-docs, and ' : ''
    return `flow child (MCP allowlist): ${quote(toolName)} is not on a delegated child's MCP allowlist, which holds ${docs}T3's ${T3_READS.join(', ')}. Report what you needed instead.`
  }
  if (rules.resources(toolName)) {
    return `flow child (MCP resources): ${quote(toolName)} reaches an MCP server around the allowlist, and a delegated child reaches MCP only through its allowlisted tools. Report what you needed instead.`
  }
  const command = shellText(host, toolName, toolInput)
  if (command === null) return 'flow child (shell): the command could not be read, so it is denied.'
  return command === undefined ? null : shellProblem(command)
}

function isAntigravity(target) {
  if (!plainObject(target) || typeof target.providerInstanceId !== 'string' || !target.providerInstanceId.trim()) return false
  if (target.environmentId !== undefined || (target.driverKind !== undefined && target.driverKind !== 'antigravity')) return false
  try {
    const { providerInstances } = JSON.parse(readFileSync(join(homedir(), '.t3', 'userdata', 'settings.json'), 'utf8'))
    return plainObject(providerInstances) && Object.hasOwn(providerInstances, target.providerInstanceId)
      && providerInstances[target.providerInstanceId]?.driver === 'antigravity'
  } catch {
    return false
  }
}

export function delegateTaskProblem(toolInput) {
  if (!plainObject(toolInput)) return 'flow delegate_task: the call could not be read, so it is refused.'
  const { runtimeMode, target, role, task } = toolInput
  if (runtimeMode === undefined || runtimeMode === null || runtimeMode === 'inherit') {
    return 'flow delegate_task (runtimeMode): every delegate_task call names runtimeMode and never passes `inherit`, because a child that inherits copies its parent\'s mode, full access included. Pass runtimeMode "auto", or "full-access" for a registered Antigravity instance.'
  }
  if (typeof runtimeMode !== 'string') return 'flow delegate_task (runtimeMode): runtimeMode is not a string, so the call is refused. Pass runtimeMode "auto".'
  const gemini = isAntigravity(target)
  if (runtimeMode === 'full-access' && !gemini) {
    return 'flow delegate_task (full access): full-access requires a verified local Antigravity instance. Check target.providerInstanceId against orchestrator_capabilities and the local T3 registry. Use "auto" for Claude or Codex.'
  }
  if (runtimeMode !== 'full-access' && (gemini || target?.driverKind === 'antigravity')) {
    return 'flow delegate_task (Gemini): pass runtimeMode "full-access" and name the Antigravity providerInstanceId from orchestrator_capabilities.'
  }
  if (role !== 'general') {
    return `flow delegate_task (role): every delegate_task call names role "general". T3 puts "Act as the <role> sub-agent for this task." ahead of the task for any other role, which moves ${CHILD_MARKER} off line 1, and a call with no role gets whatever T3's default is. Pass role "general", and name the role in the task text.`
  }
  if (!taskIsMarked(task)) {
    return `flow delegate_task (child marker): line 1 of the task must be ${CHILD_MARKER} alone, on every target: it is how a Codex child is held, and the other hosts ignore it. Put ${CHILD_MARKER} on line 1 and start the task on line 2.`
  }
  return null
}

// The shell rules are a guardrail, not a parser. Each one reads hook-policy's segments(): every
// segment of the command as its words, a string that a shell, eval or `env -S` runs read again
// as segments of its own, and the value attached to `env -S` or `--split-string=` set apart as the
// word it runs. A quoted string or a heredoc body is one opaque placeholder inside its
// word, so a quoted value keeps its place (`git -C "$WT" push` is still `-C`, a value, `push`) and
// quoted text never reads as a command. A redirection goes with its target and leaves the word it
// is attached to (`git push>log` is `git push`). A rule looks at the command word: the first word
// after VAR=value and VAR+=value assignments, shell keywords (`if`, `then`, `while`, `!` and the
// rest of KEYWORDS), a `case ... in` head, a case branch's `pattern)` and a group's `(` or `{`,
// with a leading backslash stripped and a path reduced to its basename, followed through the
// WRAPPERS below to the command they run, and for `find` into the command after -exec, -execdir,
// -ok or -okdir. The `(` that open a segment and the `)` that close it are a subshell's and are
// dropped, however many and however spaced (`( (git push) )`), and hook-policy reads a shell,
// eval or env right after a `(` as it does after a space.
// That catches the plain forms a child writes, `git push`, `env codex`, `(git push)`, `if git
// push; then`, `bash -c "gh pr create"`, `(bash -c "git push")`, `env -Scodex exec`. It does not
// catch a command word, subcommand or flag that is quoted, escaped or expanded, a command run by
// `source`, a command substitution or a command built at run time, a find command after the first
// `\;` of its -exec, a command a wrapper off the list runs, or the exotic syntax ACCEPTED_GAPS
// lists: a fd duplication or close inside a command (`git <&0 push`), a case arm written
// `x)git push` or `x ) git push`, a shell given --rcfile or --init-file ahead of -c, and an
// unquoted -c word after an option cluster. test/flow/smoke-child-guard.mjs asserts those forms
// stay allowed in ACCEPTED_GAPS, so a change to the gap is a deliberate one. Don't grow a shell
// lexer here.
//
// A placeholder's text is read back for four values the plain form quotes, and nowhere else: a
// VAR=value word (`env "X=1" codex`), `gh api`'s method (`-X "GET"`), the words of a script a
// JavaScript runtime runs (`node "$ROOT/scripts/land-merge.mjs"`, `lint-actions.mjs "survey"`),
// and the tool after acp-mcp-call.
//
// gh is read through an allowlist: its read verbs, a GET `gh api` with its short flags written
// apart, `gh auth status` and `gh --version`, and nothing else.
//
// flow's executors that push, merge or change GitHub state or a host's flow install are denied
// when a child runs one: as the command word, or as an argument of node, bun or deno. Naming one
// as an argument of anything else (`cat`, `git diff --`, `git commit --`) runs, because a child
// works on those files too. So does a run that only reads, which EXECUTORS tells from the words
// after the script: the drift audit's `lint-actions.mjs survey`, a plain `codex-trust.mjs`
// listing, and `install-agy.mjs --dry-run`.
//
// T3 tells an agent without its MCP tools to reach them through the terminal, as
// `ELECTRON_RUN_AS_NODE=1 "$T3_ACP_MCP_NODE" ... acp-mcp-call <tool> '<json>'`. The command word
// there is quoted, so acp-mcp-call is matched as a bare argument of any command too. That also
// denies `grep acp-mcp-call file`; quoting the word runs it.

const MODEL_CLIS = new Set(['claude', 'codex', 'gemini', 'agy', 'antigravity', 'acp-mcp-call'])
const ACP_CALL = 'acp-mcp-call'
// Each executor with the test, on the words after it, for a run that changes something.
const EXECUTORS = new Map(Object.entries({
  'land-merge.mjs': () => true, 'evidence-push.mjs': () => true, 'issue-claim.mjs': () => true,
  'lint-actions.mjs': ([verb]) => verb !== 'survey',
  'codex-trust.mjs': (words) => words.includes('--write'),
  'install-agy.mjs': (words) => !words.includes('--dry-run'),
}))
const JS_RUNTIMES = new Set(['node', 'nodejs', 'bun', 'deno'])
const GUARDED_T3 = new Set(['delegate_task', 'pull_request_merge'])
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/
// The wrappers followed to the command they run, each with the options that take a separate value.
// timeout's duration is skipped too. A package runner runs the command its package spec names:
// the last part of the name with any @version cut, or the bin in PACKAGE_BINS for a model CLI
// whose package ships its bin under another name. npm, pnpm and yarn are runners behind the verbs
// in RUNNER_VERBS alone, so `pnpm add @openai/codex` installs and runs nothing.
const RUNNER = ['-p', '--package']
const RUNNER_VERBS = new Map(Object.entries({ npm: ['exec', 'x'], pnpm: ['dlx', 'exec'], yarn: ['dlx'] }))
const RUNNER_GLOBALS = new Set(['--prefix', '-C', '--dir', '--cwd', '--filter', '-F', '--workspace', '-w', '--userconfig', '--registry', '--loglevel'])
const PACKAGE_BINS = new Map(Object.entries({ '@anthropic-ai/claude-code': 'claude', '@google/gemini-cli': 'gemini' }))
const SHELL = ['-o', '-O']
const WRAPPERS = new Map(Object.entries({
  env: ['-u', '--unset', '-C', '--chdir'], nice: ['-n', '--adjustment'], nohup: [], timeout: ['-s', '--signal', '-k', '--kill-after'],
  xargs: ['-a', '--arg-file', '-d', '--delimiter', '-E', '-I', '-L', '--max-lines', '-n', '--max-args', '-P', '--max-procs', '-s', '--max-chars', '--process-slot-var'],
  exec: ['-a'], command: [], builtin: [],
  sudo: ['-u', '--user', '-g', '--group', '-U', '--other-user', '-C', '--close-from', '-D', '--chdir', '-p', '--prompt', '-r', '--role', '-t', '--type', '-T', '--command-timeout', '-R', '--chroot', '--host'],
  time: ['-f', '--format', '-o', '--output'], stdbuf: ['-i', '--input', '-o', '--output', '-e', '--error'],
  npx: RUNNER, bunx: RUNNER, pnpx: RUNNER, sh: SHELL, bash: SHELL, zsh: SHELL,
  watch: ['-n', '--interval'], eval: [], setsid: [], coproc: [],
}))
// Reserved words that stand before a command, skipped as a wrapper is. A group's `(` or `{`, stuck
// to the word or standing apart, is skipped the same way, and a `)` closing the segment is dropped.
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'esac'])
// The options of find that run a command. `-exec ... \;` ends with its segment, so the command is the
// rest of the words; `-exec ... {} +` ends at the `+`, and what follows is find's again.
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir'])
// `command -v` and `command -V` look a name up and run nothing.
const LOOKUP = /^-p*[vV]/
// `&>file` and `>&file` redirect as plainly as `>file`; segments() would leave their target as a word.
const AMPERSAND_REDIRECT = /&>|>&(?![\d-])/g
const SUBSHELL_EDGES = /^[\s(]+|[\s)]+$/g
// The options of git itself that take a separate value, ahead of its subcommand.
const GIT_VALUED = new Set(['-C', '-c', '--config-env', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--list-cmds'])

const basename = (word) => word.slice(word.lastIndexOf('/') + 1)
const packageBin = (spec) => {
  const version = spec.lastIndexOf('@')
  const name = version > 0 ? spec.slice(0, version) : spec
  return PACKAGE_BINS.get(name) ?? basename(name)
}

function shellProblem(command) {
  for (const { name, args, unquote } of commandsIn(command)) {
    const cli = MODEL_CLIS.has(name) ? name : args.some((arg) => basename(arg) === ACP_CALL) ? ACP_CALL : null
    if (cli) {
      return `flow child (no model through the shell): \`${cli}\` reaches a model or T3's tools, and a delegated child reaches neither through the shell. Do the work in this session.`
    }
    if (name === 'git' && args[gitSubcommandAt(args)] === 'push') {
      return 'flow child (no git push): a delegated child never pushes; the parent publishes what the child committed.'
    }
    const executor = executorRun(name, args.map(unquote))
    if (executor) {
      return `flow child (no flow executors): this run of \`${executor}\` pushes, merges, or changes GitHub state or a host's flow install, and a delegated child does none of those. Put the command you would have run in your report for the parent. The runs that only read stay yours: \`lint-actions.mjs survey\`, a plain \`codex-trust.mjs\` listing and \`install-agy.mjs --dry-run\`.`
    }
    const problem = name === 'gh' ? ghProblem(args, unquote) : null
    if (problem) return problem
  }
  return null
}

function executorRun(name, args) {
  const words = [name, ...args]
  const at = EXECUTORS.has(name) ? 0 : JS_RUNTIMES.has(name) ? words.findIndex((word, i) => i > 0 && EXECUTORS.has(basename(word))) : -1
  if (at < 0) return undefined
  const file = basename(words[at])
  return EXECUTORS.get(file)(words.slice(at + 1)) ? file : undefined
}

export function acpCallProblem({ host, command }) {
  if (!command.includes(ACP_CALL)) return null
  for (const { name, args, unquote } of commandsIn(command)) {
    const words = [name, ...args]
    const at = words.findIndex((word) => basename(word) === ACP_CALL)
    const tool = at < 0 ? undefined : unquote(words[at + 1] ?? '')
    if (GUARDED_T3.has(tool)) return detourProblem(host, tool, '`acp-mcp-call` in the shell')
  }
  return null
}

function parseJsonObject(value) {
  if (plainObject(value)) return value
  if (typeof value !== 'string') return null
  try {
    const parsed = JSON.parse(value)
    return plainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function resolveT3ToolCall(rawArgs) {
  const inner = parseJsonObject(rawArgs)
  if (inner === null || typeof inner.name !== 'string' || inner.name === '') {
    return { error: 'flow: this T3 `tool_call` call has unreadable arguments, so it is denied.' }
  }
  const target = t3Tool('antigravity', inner.name) ?? inner.name
  if (target === 'tool_call') {
    return { error: 'flow: nested T3 `tool_call` cannot be checked, so it is denied.' }
  }
  if (target === 'delegate_task' || target === 'pull_request_merge') {
    return { tool: target, args: parseJsonObject(inner.arguments) }
  }
  return { tool: null }
}

export function resolveMcpCall(toolInput) {
  if (!plainObject(toolInput)) return { error: 'flow: this `call_mcp_tool` call\'s arguments could not be read, so it is denied.' }
  const standard = typeof toolInput.ServerName === 'string' && toolInput.ServerName !== '' &&
    typeof toolInput.ToolName === 'string' && toolInput.ToolName !== '' &&
    toolInput.server === undefined && toolInput.serverName === undefined
  if (standard) {
    if (!/t3/i.test(toolInput.ServerName)) return { tool: null }
    const direct = t3Tool('antigravity', toolInput.ToolName) ?? toolInput.ToolName
    if (direct === 'delegate_task' || direct === 'pull_request_merge') {
      return { tool: direct, args: parseJsonObject(toolInput.Arguments) }
    }
    if (direct === 'tool_call') return resolveT3ToolCall(toolInput.Arguments)
    return { tool: null }
  }
  const text = JSON.stringify(toolInput)
  const tool = [...GUARDED_T3].find((name) => text.includes(name))
  if (tool === undefined) return { tool: null }
  const servers = ['ServerName', 'server', 'serverName'].map((key) => toolInput[key]).filter((value) => value !== undefined)
  const elsewhere = servers.length > 0 && servers.every((name) => typeof name === 'string' && name !== '' && !/t3/i.test(name))
  return elsewhere ? { tool: null } : { error: detourProblem('antigravity', tool, '`call_mcp_tool`') }
}

const detourProblem = (host, tool, via) =>
  `flow: ${via} would run T3's ${tool} where flow's ${tool === 'delegate_task' ? 'delegate_task rules (runtimeMode, role, the child marker)' : 'managed-merge rule'} cannot read the call. ` +
    `Call the MCP tool \`${t3ToolName(host, tool)}\` itself. If this session does not have that tool, say so instead of reaching it another way.`

const commandsIn = (command) => segments(command.replace(AMPERSAND_REDIRECT, '>')).flatMap(({ held, unquote }) =>
  commandsOf(argvOf(held.replace(SUBSHELL_EDGES, '').split(/\\?\s+/).filter(Boolean)), unquote).map((found) => ({ ...found, unquote })))

// A segment's words without its redirections. An operator takes its target with it, attached or
// as the next word, and leaves the word it is attached to unless that is a file descriptor:
// `push>log` is `push`, and `2>log` is nothing.
function argvOf(words) {
  const argv = []
  for (let at = 0; at < words.length; at++) {
    const cut = words[at].search(/[<>]/)
    if (cut < 0) { argv.push(words[at]); continue }
    const before = words[at].slice(0, cut)
    if (before !== '' && !/^\d+$/.test(before)) argv.push(before)
    if (/^[<>]+\|?$/.test(words[at].slice(cut))) at++
  }
  return argv
}

function commandsOf(words, unquote) {
  const found = commandOf(words, unquote)
  if (!found) return []
  const runs = [found]
  if (found.name !== 'find') return runs
  for (let at = 0; at < found.args.length; at++) {
    if (!FIND_EXEC.has(found.args[at])) continue
    const end = found.args.indexOf('+', at)
    runs.push(...commandsOf(found.args.slice(at + 1, end < 0 ? undefined : end), unquote))
  }
  return runs
}

function commandOf(words, unquote) {
  words = words.length ? [...words.slice(0, -1), words.at(-1).replace(/\)+$/, '')].filter(Boolean) : words
  let runner = false
  for (let at = 0; at < words.length;) {
    const open = words[at].replace(/^[({]+/, '')
    if (open === '' || KEYWORDS.has(open) || ASSIGNMENT.test(unquote(open)) || open.endsWith(')')) { at++; continue }
    if (open === 'case') {
      const head = words.indexOf('in', at + 1)
      if (head < 0) return null
      at = head + 1
      continue
    }
    const word = open.replace(/^\\/, '')
    const name = runner ? packageBin(word) : basename(word)
    const verbAt = runnerVerbAt(name, words, at)
    const verbRunner = verbAt >= 0
    const takesValue = verbRunner ? RUNNER : WRAPPERS.get(name)
    if (!takesValue) return { name, args: words.slice(at + 1) }
    at = verbRunner ? verbAt + 1 : at + 1
    while (at < words.length && words[at].startsWith('-') && words[at] !== '-') {
      if (words[at] === '--') { at++; break }
      if (name === 'command' && LOOKUP.test(words[at])) return null
      at += takesValue.includes(words[at]) ? 2 : 1
    }
    if (name === 'timeout') at++
    runner = takesValue === RUNNER
  }
  return null
}

function runnerVerbAt(name, words, at) {
  const verbs = RUNNER_VERBS.get(name)
  if (!verbs) return -1
  let next = at + 1
  while (next < words.length && words[next].startsWith('-') && words[next] !== '--') next += RUNNER_GLOBALS.has(words[next]) ? 2 : 1
  return verbs.includes(words[next]) ? next : -1
}

function gitSubcommandAt(args) {
  let at = 0
  while (at < args.length && args[at].startsWith('-')) at += GIT_VALUED.has(args[at]) ? 2 : 1
  return at
}

const GH_GROUPS = new Set(['pr', 'issue', 'release', 'repo', 'run', 'workflow', 'label', 'gist'])
const GH_READS = new Set(['view', 'list', 'status', 'diff', 'checks', 'search'])
// `gh search` reads by what it searches for, so its verbs are the kinds of thing searched.
const GH_SEARCHES = new Set(['code', 'commits', 'issues', 'prs', 'repos'])
const GH_DENIED = (what) => `flow child (gh reads only): \`gh ${what}\` is not one of the gh reads a delegated child runs, and a child changes nothing on GitHub. The reads are gh pr, issue, release, repo, run, workflow, label or gist with view, list, status, diff, checks or search; gh search; gh api as a GET; gh auth status; gh --version. Put anything else in your report for the parent.`

function ghProblem(args, unquote) {
  if (args.length === 1 && args[0] === '--version') return null
  const verbAfter = (from) => {
    let at = from
    while (at < args.length && args[at].startsWith('-')) at += args[at] === '-R' || args[at] === '--repo' ? 2 : 1
    return at
  }
  const groupAt = verbAfter(0)
  const group = args[groupAt]
  if (group === undefined) return GH_DENIED(args.map(unquote).join(' ').slice(0, 80))
  if (group === 'api') return ghApiProblem(args.slice(groupAt + 1), unquote)
  const verbAt = verbAfter(groupAt + 1)
  const verb = args[verbAt]
  if (verb === undefined) return GH_DENIED(unquote(group).slice(0, 80))
  // `gh auth status` is a read only as exactly those two words: --show-token (-t) prints the
  // credential into the transcript, and gh parses it wherever it sits, before either word too.
  const reads = (args.length === 2 && args[0] === 'auth' && args[1] === 'status') || (group === 'search' && GH_SEARCHES.has(verb)) ||
    (GH_GROUPS.has(group) && GH_READS.has(verb))
  return reads ? null : GH_DENIED(`${unquote(group)} ${unquote(verb)}`.slice(0, 80))
}

function ghApiProblem(args, unquote) {
  const denied = 'flow child (gh reads only): this `gh api` call can change GitHub (a method other than GET, or -f, -F, --field, --raw-field or --input), and a delegated child changes nothing there. Read with a plain `gh api <endpoint>` GET.'
  for (let at = 0; at < args.length; at++) {
    const word = args[at]
    if (/^-[^-]{2,}/.test(word)) {
      return `flow child (gh api separate flags): \`${unquote(word).slice(0, 40)}\` clusters short flags, which can hide a method or a field, so a delegated child writes each gh api flag apart, as \`-X GET\`.`
    }
    let method = null
    if (word === '-X' || word === '--method') method = args[++at] ?? ''
    else if (word.startsWith('--method=')) method = word.slice('--method='.length)
    if (method !== null && unquote(method).toUpperCase() !== 'GET') return denied
    if (word === '-f' || word === '-F' || /^--(?:field|raw-field|input)(?:=|$)/.test(word)) return denied
  }
  return null
}
