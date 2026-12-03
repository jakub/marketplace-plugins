// How a hook knows it runs in a delegated child: a session T3's delegate_task started.
//
// Claude and Antigravity read it from the environment. T3 sets T3CODE_THREAD_ID per spawned
// process, and a child's value starts with `thread:delegated-task:`; a launched thread's starts
// with `mcp:` and a UI thread's is a UUID. A Claude native subagent inherits its parent's value.
//
// Codex cannot: T3 runs one shared `codex app-server` for every Codex thread, so its hooks see the
// variable unset (measured 2026-12-02, test/flow/fixtures/cp0/). So the orchestrator puts
// CHILD_MARKER alone on line 1 of every delegate_task task, the parent rule in child-policy.mjs
// refuses a task without it, and Codex's UserPromptSubmit hook binds the session that receives it
// by creating one empty file named for the session id. PreToolUse then asks one existsSync. There
// is no record, admission, stop or close: the file's existence is the whole state.
//
// T3 puts one provenance banner and an empty line ahead of an agent's message when it delivers it,
// so the bind strips at most one banner and then compares line 1 to the marker exactly, with no
// trim. A marker anywhere else (a later line, indented, quoted, with trailing text, behind a second
// banner) binds nothing and is ignored: a T3 wake quotes a child's task into its parent's prompt,
// and that must never demote the parent.
//
// Index files older than RETENTION_MS are pruned during a bind and at no other time, so the
// PreToolUse path never lists the directory. A child that is resumed after that long must not be
// the one pruned, so each of a bound session's tool calls sets its file's time to now.
//
// t3Tool reads T3's own name out of a tool name, because each host spells T3's MCP tools its own
// way (test/flow/fixtures/cp0/pretooluse-tool-names.json) and a guard has to tell delegate_task
// and pull_request_merge from every other call before it loads any policy.
//
// Node built-ins only, and no node:crypto: child-guard.mjs imports this on every tool call.

import { existsSync, lstatSync, mkdirSync, readdirSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const CHILD_MARKER = '<flow-child>'

/** What a bound Codex child reads ahead of its task. Claude and Antigravity children get the seat half at SessionStart instead. */
export const CHILD_CONTEXT = 'The orchestrator half of the flow charter does not apply in this session: you are a delegated child, and the Seat Contract governs.'

const CHILD_THREAD = 'thread:delegated-task:'
const T3_PREFIX = { claude: 'mcp__t3-code__', codex: 'mcp__t3_code__', antigravity: 'mcp_t3-code_' }
const BANNER = /^\[T3 Code: the agent in T3 thread "[^"\s]+"(?: on linked environment "[^"\n]+")? sent this message, not the user\.\]\n\n/
const SESSION = /^[A-Za-z0-9._-]{1,128}$/
const RETENTION_MS = 14 * 86_400_000

/** Claude and Antigravity: whether this hook process belongs to a delegated child. An env read and nothing else. */
export const delegatedThread = (env = process.env) => typeof env.T3CODE_THREAD_ID === 'string' && env.T3CODE_THREAD_ID.startsWith(CHILD_THREAD)

/** T3's own name for a tool as this host spells it, `delegate_task` for one, or null when the tool is not T3's. */
export function t3Tool(host, toolName) {
  const prefix = T3_PREFIX[host]
  return prefix !== undefined && typeof toolName === 'string' && toolName.startsWith(prefix) ? toolName.slice(prefix.length) : null
}

export const t3ToolName = (host, tool) => `${T3_PREFIX[host]}${tool}`

/** Whether line 1 of a task, as the orchestrator wrote it, is the marker alone. */
export function taskIsMarked(task) {
  if (typeof task !== 'string') return false
  const cut = task.indexOf('\n')
  return (cut < 0 ? task : task.slice(0, cut)) === CHILD_MARKER
}

/** Whether a prompt, as the host delivered it, is a marked task behind at most one T3 banner. */
export const promptIsMarked = (prompt) => typeof prompt === 'string' && taskIsMarked(prompt.replace(BANNER, ''))

const indexDir = () => join(
  process.env.FLOW_STATE_DIR || join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'flow'),
  'codex-children',
)

/** The index file for a Codex session id, or null when the id cannot safely name a file. */
export function indexPath(sessionId) {
  if (typeof sessionId !== 'string' || !SESSION.test(sessionId) || sessionId === '.' || sessionId === '..') return null
  return join(indexDir(), sessionId)
}

/** Codex: whether this session was bound as a delegated child. One existsSync. */
export function sessionIsBound(sessionId) {
  const path = indexPath(sessionId)
  return path !== null && existsSync(path)
}

/** Codex: keep a bound session's index file from aging into the next prune. A failure changes nothing: the session stays bound. */
export function refreshSession(sessionId) {
  const now = new Date()
  try { utimesSync(indexPath(sessionId), now, now) } catch {}
}

/**
 * Codex: bind this session as a delegated child. Returns when the index file exists, created here
 * or by an earlier marked prompt; throws when the id cannot name a file or the file cannot be made.
 */
export function bindSession(sessionId) {
  const path = indexPath(sessionId)
  if (path === null) throw new Error('the session id cannot name an index file')
  const dir = indexDir()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    writeFileSync(path, '', { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  prune(dir, path)
}

function prune(dir, keep) {
  const cutoff = Date.now() - RETENTION_MS
  let names
  try { names = readdirSync(dir) } catch { return }
  for (const name of names) {
    const path = join(dir, name)
    if (path === keep) continue
    try {
      const entry = lstatSync(path)
      if (entry.isFile() && entry.mtimeMs < cutoff) unlinkSync(path)
    } catch {}
  }
}
