// Child policy: what flow decides about a delegated child's tool calls and about a parent's
// delegate_task call, with no hook event names and no wire shapes. An adapter in hooks/scripts/
// reads the call, asks here, and prints the answer in its host's shape. lib/child-index.mjs says
// which session is a child, and an adapter loads this module only once that is known or the call
// is T3's delegate_task.
//
//   childCallProblem      the hold on a delegated child. A child does its work itself, so it is
//                         denied every tool that starts another agent, every question to the
//                         human, every MCP tool off a short allowlist of reads, the unprefixed
//                         tools that reach an MCP server another way, and through the shell
//                         `git push`, any gh but its reads, the CLIs that reach a model or
//                         T3's tools, and flow's own executors that push, merge or change
//                         GitHub state. Every other call is allowed.
//   delegateTaskProblem   the parent rule, on every delegate_task call in every session.
//                         - runtimeMode is named and is never `inherit`: a child that inherits
//                           copies its parent's mode, full access included.
//                         - `full-access` goes to the `antigravity` instance alone, whose `auto`
//                           mode is broken.
//                         - role is left out or is `general`: for any other role T3 puts
//                           "Act as the <role> sub-agent for this task." and an empty line ahead
//                           of the task (taskPrompt, T3 0.1.13), which moves the marker off line 1.
//                         - line 1 of the task is CHILD_MARKER alone. It is required on every
//                           target, so the Codex hold never depends on the orchestrator knowing
//                           which instance is Codex. A Claude or Antigravity child ignores the line.
//   acpCallProblem        every session's shell: T3's `acp-mcp-call` fallback aimed at
//                         delegate_task or pull_request_merge is refused, because the parent rule
//                         and the merge rule read the MCP tool's call and cannot read a shell
//                         string's JSON.
//   mcpCallProblem        a parent on Antigravity: `call_mcp_tool` aimed at the same two tools is
//                         refused for the same reason.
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
// tools and write_stdin.
//
// The hold is a guardrail for a confused or prompt-injected child, at the posture native seats
// run under, not a sandbox. It reads tool names and the plain forms of a shell command, as the
// shell rules below say. Raw network egress and a same-user process are out of its reach.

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

const CODEX_AGENTS = oneOf('spawn_agents_on_csv', 'send_input', 'resume_agent', 'wait_agent', 'close_agent')
const AGY_AGENTS = oneOf('invoke_subagent', 'define_subagent', 'manage_subagents', 'send_message', 'run_workflow', 'swarm', 'schedule')

// Per host: the prefix every MCP tool name carries, the allowlisted MCP tools that are not T3's,
// the tools that start or drive another agent, the tools that ask the human, the unprefixed tools
// that reach an MCP server, and the text a call hands a shell. `shell` answers undefined for a
// call that hands a shell nothing and null for one whose text is missing. Codex's write_stdin
// polls with no chars, so a missing `chars` there is empty text.
const HOSTS = {
  claude: {
    mcp: 'mcp__',
    docs: CONTEXT7,
    spawns: oneOf('Agent', 'Task', 'Workflow', 'SendMessage', 'CronCreate', 'RemoteTrigger', 'ScheduleWakeup'),
    questions: oneOf('AskUserQuestion'),
    resources: oneOf('ListMcpResourcesTool', 'ReadMcpResourceTool', 'ReadMcpResourceDirTool'),
    shell: (name, input) => (name === 'Bash' ? input.command ?? null : undefined),
  },
  codex: {
    mcp: 'mcp__',
    docs: [],
    spawns: (name) => name.endsWith('spawn_agent') || name.startsWith('collaboration') || CODEX_AGENTS(name),
    questions: oneOf('request_user_input', 'request_user_input_async'),
    resources: oneOf('list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'),
    shell: (name, input) => (name === 'Bash' ? input.command ?? null : name.endsWith('write_stdin') ? input.chars ?? '' : undefined),
  },
  antigravity: {
    mcp: 'mcp_',
    docs: [],
    spawns: (name) => AGY_AGENTS(name) || /^browser_.*agent/.test(name),
    questions: oneOf('ask_question', 'send_to_user', 'notify_user'),
    resources: oneOf('list_resources', 'list_resource_templates', 'read_resource', 'call_mcp_tool'),
    shell: (name, input) => {
      if (name === 'run_command') return input.CommandLine ?? null
      if (name === 'send_command_input' || (name === 'manage_task' && input.Action === 'send_input')) return input.Input ?? input.Text ?? input.CommandLine ?? null
      return undefined
    },
  },
}

export function shellText(host, toolName, toolInput) {
  const readable = plainObject(toolInput)
  const text = HOSTS[host].shell(toolName, readable ? toolInput : {})
  if (text === undefined) return undefined
  return readable && typeof text === 'string' ? text : null
}

/**
 * Why a delegated child on this host may not make this call, or null when the hold allows it.
 * toolInput is the tool's arguments as the host sent them. Every reason names its rule.
 */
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

/** Why this delegate_task call is refused, or null. toolInput is the call's arguments; each reason says what to pass. */
export function delegateTaskProblem(toolInput) {
  if (!plainObject(toolInput)) return 'flow delegate_task: the call could not be read, so it is refused.'
  const { runtimeMode, target, role, task } = toolInput
  if (runtimeMode === undefined || runtimeMode === null || runtimeMode === 'inherit') {
    return 'flow delegate_task (runtimeMode): every delegate_task call names runtimeMode and never passes `inherit`, because a child that inherits copies its parent\'s mode, full access included. Pass runtimeMode "auto", or "full-access" when target.providerInstanceId is "antigravity".'
  }
  if (typeof runtimeMode !== 'string') return 'flow delegate_task (runtimeMode): runtimeMode is not a string, so the call is refused. Pass runtimeMode "auto".'
  if (runtimeMode === 'full-access' && !(plainObject(target) && target.providerInstanceId === 'antigravity')) {
    return 'flow delegate_task (full access): runtimeMode "full-access" goes to the antigravity instance alone, whose auto mode is broken. Pass runtimeMode "auto" for this target, or name target.providerInstanceId "antigravity".'
  }
  if (role !== undefined && role !== 'general') {
    return `flow delegate_task (role): T3 puts "Act as the <role> sub-agent for this task." ahead of the task for any role but general, which moves ${CHILD_MARKER} off line 1. Pass role "general" or leave role out, and name the role in the task text.`
  }
  if (!taskIsMarked(task)) {
    return `flow delegate_task (child marker): line 1 of the task must be ${CHILD_MARKER} alone, on every target: it is how a Codex child is held, and the other hosts ignore it. Put ${CHILD_MARKER} on line 1 and start the task on line 2.`
  }
  return null
}

// The shell rules are a guardrail, not a parser. Each one reads hook-policy's segments(): every
// segment of the command as its words, and a string that a shell, eval or `env -S` runs read again
// as segments of its own. A quoted string or a heredoc body is one opaque placeholder inside its
// word, so a quoted value keeps its place (`git -C "$WT" push` is still `-C`, a value, `push`) and
// quoted text never reads as a command. A redirection goes with its target and leaves the word it
// is attached to (`git push>log` is `git push`). A rule looks at the command word: the first word
// after VAR=value assignments, shell keywords (`if`, `then`, `while`, `!` and the rest of
// KEYWORDS), a `case ... in` head, a case branch's `pattern)` and a group's `(` or `{`, with a
// leading backslash stripped and a path reduced to its basename, followed through the WRAPPERS
// below to the command they run, and for `find` into the command after -exec, -execdir, -ok or
// -okdir. That catches the plain forms a child writes, `git push`, `env codex`, `(git push)`, `if
// git push; then`, `bash -c "gh pr create"`. It does not catch a command word, subcommand or flag
// that is quoted, escaped or expanded, a command run by `source`, a command substitution or a
// command built at run time, a find command after the first `\;` of its -exec, or a command a
// wrapper off the list runs. test/flow/smoke-child-guard.mjs asserts those forms stay allowed, so a
// change to the gap is a deliberate one. Don't grow a shell lexer here.
//
// A placeholder's text is read back for four values the plain form quotes, and nowhere else: a
// VAR=value word (`env "X=1" codex`), `gh api`'s method (`-X "GET"`), the path of a script a
// JavaScript runtime runs (`node "$ROOT/scripts/land-merge.mjs"`), and the tool after acp-mcp-call.
//
// gh is read through an allowlist: its read verbs, a GET `gh api` with its short flags written
// apart, `gh auth status` and `gh --version`, and nothing else.
//
// flow's executors that push, merge or change GitHub state are denied when a child runs one: as
// the command word, or as an argument of node, bun or deno. Naming one as an argument of anything
// else (`cat`, `git diff --`, `git commit --`) runs, because a child works on those files too.
//
// T3 tells an agent without its MCP tools to reach them through the terminal, as
// `ELECTRON_RUN_AS_NODE=1 "$T3_ACP_MCP_NODE" ... acp-mcp-call <tool> '<json>'`. The command word
// there is quoted, so acp-mcp-call is matched as a bare argument of any command too. That also
// denies `grep acp-mcp-call file`; quoting the word runs it.

const MODEL_CLIS = new Set(['claude', 'codex', 'agy', 'antigravity', 'acp-mcp-call'])
const ACP_CALL = 'acp-mcp-call'
const EXECUTORS = new Set(['land-merge.mjs', 'evidence-push.mjs', 'issue-claim.mjs', 'lint-actions.mjs'])
const JS_RUNTIMES = new Set(['node', 'nodejs', 'bun', 'deno'])
const GUARDED_T3 = new Set(['delegate_task', 'pull_request_merge'])
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
// The wrappers followed to the command they run, each with the options that take a separate value.
// timeout's duration is skipped too. A package runner runs the command its package spec names.
const RUNNER = ['-p', '--package']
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
// The options of git itself that take a separate value, ahead of its subcommand.
const GIT_VALUED = new Set(['-C', '-c', '--config-env', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--list-cmds'])

const basename = (word) => word.slice(word.lastIndexOf('/') + 1)

function shellProblem(command) {
  for (const { name, args, unquote } of commandsIn(command)) {
    const cli = MODEL_CLIS.has(name) ? name : args.some((arg) => basename(arg) === ACP_CALL) ? ACP_CALL : null
    if (cli) {
      return `flow child (no model through the shell): \`${cli}\` reaches a model or T3's tools, and a delegated child reaches neither through the shell. Do the work in this session.`
    }
    if (name === 'git' && args[gitSubcommandAt(args)] === 'push') {
      return 'flow child (no git push): a delegated child never pushes; the parent publishes what the child committed.'
    }
    const executor = EXECUTORS.has(name) ? name : JS_RUNTIMES.has(name) ? args.map((arg) => basename(unquote(arg))).find((file) => EXECUTORS.has(file)) : undefined
    if (executor) {
      return `flow child (no flow executors): \`${executor}\` pushes, merges or changes GitHub state itself, and a delegated child does none of those. Put the command you would have run in your report for the parent.`
    }
    const problem = name === 'gh' ? ghProblem(args, unquote) : null
    if (problem) return problem
  }
  return null
}

export function acpCallProblem({ host, command }) {
  if (!command.includes(ACP_CALL)) return null
  for (const { name, args, unquote } of commandsIn(command)) {
    const words = [name, ...args]
    const at = words.findIndex((word) => basename(word) === ACP_CALL)
    const tool = at < 0 ? undefined : words.slice(at + 1).map(unquote).find((word) => GUARDED_T3.has(word))
    if (tool) return detourProblem(host, tool, '`acp-mcp-call` in the shell')
  }
  return null
}

export function mcpCallProblem(toolInput) {
  const input = plainObject(toolInput) ? toolInput : {}
  const named = (...keys) => keys.map((key) => input[key]).find((value) => typeof value === 'string')
  const server = named('ServerName', 'server', 'serverName')
  const name = named('ToolName', 'tool', 'toolName') ?? ''
  const tool = t3Tool('antigravity', name) ?? name
  if (!GUARDED_T3.has(tool) || (server !== undefined && !/^t3[-_]code$/.test(server))) return null
  return detourProblem('antigravity', tool, '`call_mcp_tool`')
}

const detourProblem = (host, tool, via) =>
  `flow: ${via} would run T3's ${tool} where flow's ${tool === 'delegate_task' ? 'delegate_task rules (runtimeMode, role, the child marker)' : 'managed-merge rule'} cannot read the call. ` +
    `Call the MCP tool \`${t3ToolName(host, tool)}\` itself. If this session does not have that tool, say so instead of reaching it another way.`

const commandsIn = (command) => segments(command.replace(AMPERSAND_REDIRECT, '>')).flatMap(({ held, unquote }) =>
  commandsOf(argvOf(held.split(/\\?\s+/).filter(Boolean)), unquote).map((found) => ({ ...found, unquote })))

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

/** Every command a segment's words run, as {name, args}: its command word, and for `find` each command after an -exec. */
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

// The command words run: {name, args}, or null when the segment runs no command.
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
    let name = basename(word)
    if (runner) name = name.split('@')[0]
    const npmExec = name === 'npm' && ['exec', 'x'].includes(words[at + 1])
    const takesValue = npmExec ? RUNNER : WRAPPERS.get(name)
    if (!takesValue) return { name, args: words.slice(at + 1) }
    at += npmExec ? 2 : 1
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

/** Where git's subcommand sits in the words after `git`: past its own options and the separate values some take. */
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

/** Why a gh call with these words after `gh` is more than a read, or null. */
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
