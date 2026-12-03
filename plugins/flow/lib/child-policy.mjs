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
//                         `git push`, any gh but its reads, and the CLIs that reach a model or
//                         T3's tools. Every other call is allowed.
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
//
// Tool names differ by host and are matched exactly, from HOSTS below. Claude's and Codex's were
// read from live hook payloads (test/flow/fixtures/cp0/pretooluse-tool-names.json). Codex 0.173.0
// hands its spawn to the hook as `collaborationspawn_agent` with an encrypted message, so a spawn
// is matched by name and never by content. Antigravity's names are the design's, not yet read
// from a payload.
//
// The hold is a guardrail for a confused or prompt-injected child, at the posture native seats
// run under, not a sandbox. It reads tool names and the plain forms of a shell command, as The
// shell below says. Raw network egress and a same-user process are out of its reach.

import { CHILD_MARKER, t3Tool, taskIsMarked } from './child-index.mjs'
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

// Per host: the prefix every MCP tool name carries, the allowlisted MCP tools that are not T3's,
// the tools that start or drive another agent, the tools that ask the human, the unprefixed tools
// that reach an MCP server, and the shell tool with the field its command arrives in.
const HOSTS = {
  claude: {
    mcp: 'mcp__',
    docs: CONTEXT7,
    spawns: oneOf('Agent', 'Task', 'Workflow', 'SendMessage', 'CronCreate', 'RemoteTrigger', 'ScheduleWakeup'),
    questions: oneOf('AskUserQuestion'),
    resources: oneOf('ListMcpResourcesTool', 'ReadMcpResourceTool', 'ReadMcpResourceDirTool'),
    shell: { tool: 'Bash', field: 'command' },
  },
  codex: {
    mcp: 'mcp__',
    docs: [],
    spawns: (name) => name.endsWith('spawn_agent') || name.startsWith('collaboration'),
    questions: oneOf('request_user_input', 'request_user_input_async'),
    resources: oneOf('list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'),
    shell: { tool: 'Bash', field: 'command' },
  },
  antigravity: {
    mcp: 'mcp_',
    docs: [],
    spawns: oneOf('invoke_subagent', 'define_subagent', 'manage_subagents', 'send_message', 'run_workflow', 'swarm', 'schedule'),
    questions: oneOf('ask_question', 'send_to_user'),
    resources: oneOf('list_resources', 'read_resource', 'call_mcp_tool'),
    shell: { tool: 'run_command', field: 'CommandLine' },
  },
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
  if (toolName === rules.shell.tool) {
    const command = plainObject(toolInput) ? toolInput[rules.shell.field] : undefined
    if (typeof command !== 'string') return 'flow child (shell): the command could not be read, so it is denied.'
    return shellProblem(command)
  }
  return null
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

// ----- the shell
//
// A guardrail, not a parser. Each rule reads hook-policy's segments(): every segment of the
// command with its quoted text and heredoc bodies blanked, and a string a shell or eval runs
// (`bash -c '...'`) read again as segments of its own. A rule looks at the command word: the first
// word after VAR=value assignments, shell keywords (`if`, `then`, `while`, `!` and the rest of
// KEYWORDS) and a group's `(` or `{`, with a leading backslash stripped and a path reduced to its
// basename, followed through the WRAPPERS below to the command they run, and for `find` into the
// command after -exec, -execdir, -ok or -okdir. That catches the plain forms a child writes,
// `git push`, `env codex`, `(git push)`, `if git push; then`, `bash -c "gh pr create"`. It does
// not catch a command word or argument that is quoted, escaped or expanded, a command run by
// `source`, a command substitution or a command built at run time, a find command after the first
// `\;` of its -exec, or a command a wrapper off the list runs. test/flow/smoke-child-guard.mjs
// asserts those forms stay allowed, so a change to the gap is a deliberate one. Don't grow a
// shell lexer here.
//
// gh is read through an allowlist: its read verbs, a GET `gh api` with its short flags written
// apart, `gh auth status` and `gh --version`, and nothing else.
//
// T3 tells an agent without its MCP tools to reach them through the terminal, as
// `ELECTRON_RUN_AS_NODE=1 "$T3_ACP_MCP_NODE" ... acp-mcp-call <tool> '<json>'`. The command word
// there is quoted, so acp-mcp-call is matched as a bare argument of any command too. That also
// denies `grep acp-mcp-call file`; quoting the word runs it.

const MODEL_CLIS = new Set(['claude', 'codex', 'agy', 'antigravity', 'acp-mcp-call'])
const ACP_CALL = 'acp-mcp-call'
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
  watch: ['-n', '--interval'], eval: [],
}))
// Reserved words that stand before a command, skipped as a wrapper is. A group's `(` or `{`, stuck
// to the word or standing apart, is skipped the same way, and a `)` closing the segment is dropped.
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!'])
// The options of find that run a command. `-exec ... \;` ends with its segment, so the command is the
// rest of the words; `-exec ... {} +` ends at the `+`, and what follows is find's again.
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir'])
// `command -v` and `command -V` look a name up and run nothing.
const LOOKUP = /^-p*[vV]/
// `&>file` and `>&file` redirect as plainly as `>file`; segments() would leave their target as a word.
const AMPERSAND_REDIRECT = /&>|>&(?![\d-])/g
// The options of git itself that take a separate value, ahead of its subcommand.
const GIT_VALUED = new Set(['-C', '-c', '--config-env', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--list-cmds'])

function shellProblem(command) {
  for (const { name, args } of segmentWords(command).flatMap(commandsOf)) {
    const cli = MODEL_CLIS.has(name) ? name : args.some((arg) => arg.slice(arg.lastIndexOf('/') + 1) === ACP_CALL) ? ACP_CALL : null
    if (cli) {
      return `flow child (no model through the shell): \`${cli}\` reaches a model or T3's tools, and a delegated child reaches neither through the shell. Do the work in this session.`
    }
    if (name === 'git' && args[gitSubcommandAt(args)] === 'push') {
      return 'flow child (no git push): a delegated child never pushes; the parent publishes what the child committed.'
    }
    const problem = name === 'gh' ? ghProblem(args) : null
    if (problem) return problem
  }
  return null
}

/** Every segment of a shell command as its words, quoted text blanked and redirections dropped. */
export const segmentWords = (command) => segments(command.replace(AMPERSAND_REDIRECT, '>')).map(({ bare }) => argvOf(bare.split(/\\?\s+/).filter(Boolean)))

// A segment's words without its redirections: a word holding `<` or `>` is one (quoted text is
// blanked, so neither can be inside one), and an operator standing alone takes its target with it.
function argvOf(words) {
  const argv = []
  for (let at = 0; at < words.length; at++) {
    if (!/[<>]/.test(words[at])) argv.push(words[at])
    else if (/^\d*[<>]+\|?$/.test(words[at])) at++
  }
  return argv
}

/** Every command a segment's words run, as {name, args}: its command word, and for `find` each command after an -exec. */
export function commandsOf(words) {
  const found = commandOf(words)
  if (!found) return []
  const runs = [found]
  if (found.name !== 'find') return runs
  for (let at = 0; at < found.args.length; at++) {
    if (!FIND_EXEC.has(found.args[at])) continue
    const end = found.args.indexOf('+', at)
    runs.push(...commandsOf(found.args.slice(at + 1, end < 0 ? undefined : end)))
  }
  return runs
}

// The command words run: {name, args}, or null when the segment runs no command.
function commandOf(words) {
  words = words.length ? [...words.slice(0, -1), words.at(-1).replace(/\)+$/, '')].filter(Boolean) : words
  let runner = false
  for (let at = 0; at < words.length;) {
    const open = words[at].replace(/^[({]+/, '')
    if (open === '' || KEYWORDS.has(open) || ASSIGNMENT.test(open)) { at++; continue }
    const word = open.replace(/^\\/, '')
    let name = word.slice(word.lastIndexOf('/') + 1)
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
export function gitSubcommandAt(args) {
  let at = 0
  while (at < args.length && args[at].startsWith('-')) at += GIT_VALUED.has(args[at]) ? 2 : 1
  return at
}

// ----- gh

const GH_GROUPS = new Set(['pr', 'issue', 'release', 'repo', 'run', 'workflow', 'label', 'gist'])
const GH_READS = new Set(['view', 'list', 'status', 'diff', 'checks', 'search'])
// `gh search` reads by what it searches for, so its verbs are the kinds of thing searched.
const GH_SEARCHES = new Set(['code', 'commits', 'issues', 'prs', 'repos'])
const GH_DENIED = (what) => `flow child (gh reads only): \`gh ${what}\` is not one of the gh reads a delegated child runs, and a child changes nothing on GitHub. The reads are gh pr, issue, release, repo, run, workflow, label or gist with view, list, status, diff, checks or search; gh search; gh api as a GET; gh auth status; gh --version. Put anything else in your report for the parent.`

/** Why a gh call with these words after `gh` is more than a read, or null. */
export function ghProblem(args) {
  if (args.length === 1 && args[0] === '--version') return null
  const verbAfter = (from) => {
    let at = from
    while (at < args.length && args[at].startsWith('-')) at += args[at] === '-R' || args[at] === '--repo' ? 2 : 1
    return at
  }
  const groupAt = verbAfter(0)
  const group = args[groupAt]
  if (group === undefined) return GH_DENIED(args.join(' ').slice(0, 80))
  if (group === 'api') return ghApiProblem(args.slice(groupAt + 1))
  const verbAt = verbAfter(groupAt + 1)
  const verb = args[verbAt]
  if (verb === undefined) return GH_DENIED(group)
  // `gh auth status` is a read only as exactly those two words: --show-token (-t) prints the
  // credential into the transcript, and gh parses it wherever it sits, before either word too.
  const reads = (args.length === 2 && args[0] === 'auth' && args[1] === 'status') || (group === 'search' && GH_SEARCHES.has(verb)) ||
    (GH_GROUPS.has(group) && GH_READS.has(verb))
  return reads ? null : GH_DENIED(`${group} ${verb}`)
}

function ghApiProblem(args) {
  const denied = 'flow child (gh reads only): this `gh api` call can change GitHub (a method other than GET, or -f, -F, --field, --raw-field or --input), and a delegated child changes nothing there. Read with a plain `gh api <endpoint>` GET.'
  for (let at = 0; at < args.length; at++) {
    const word = args[at]
    if (/^-[^-]{2,}/.test(word)) {
      return `flow child (gh api separate flags): \`${word.slice(0, 40)}\` clusters short flags, which can hide a method or a field, so a delegated child writes each gh api flag apart, as \`-X GET\`.`
    }
    let method = null
    if (word === '-X' || word === '--method') method = args[++at] ?? ''
    else if (word.startsWith('--method=')) method = word.slice('--method='.length)
    if (method !== null && method.toUpperCase() !== 'GET') return denied
    if (word === '-f' || word === '-F' || /^--(?:field|raw-field|input)(?:=|$)/.test(word)) return denied
  }
  return null
}
