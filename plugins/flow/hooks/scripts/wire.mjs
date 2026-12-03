// Wire formats, owned by the adapters. Not a registered hook: this is the helper the
// hook scripts share so lib/hook-policy.mjs and lib/seat-policy.mjs can stay free of event
// names, output shapes, and harness envelopes. If Claude and Codex ever diverge on an
// accepted answer shape, the fork happens here without touching policy.
//
// Every answer is built to the exact shape, with no extra keys: Codex fails open on a
// hookSpecificOutput carrying a key it does not know, so a stray key turns a deny into a
// pass. On Claude and Codex no helper emits an explicit allow; a hook that allows prints nothing.
// Antigravity is the exception: its PreToolUse reads `{}` as a deny, so its adapter always answers
// with agyAllow or agyDeny.

import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'

/** The PreToolUse deny result both harnesses accept today. */
export const preToolDeny = (reason) => ({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: reason,
  },
})

/**
 * The PreToolUse ask result. Claude only: Codex reads an unsupported `ask` as a hook failure and
 * runs the command anyway (observed on Codex CLI 0.149.1, still true on 0.152.0), which is why
 * publish-guard-codex.mjs denies where publish-guard.mjs asks. Never return this to Codex.
 */
export const preToolAsk = (reason) => ({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'ask',
    permissionDecisionReason: reason,
  },
})

/**
 * The UserPromptSubmit answer that adds context the model reads before the prompt. Both
 * harnesses deliver additionalContext to the model (measured on Claude Code 2.1.288 and
 * Codex 0.160.0).
 */
export const promptContext = (text) => ({
  hookSpecificOutput: {
    hookEventName: 'UserPromptSubmit',
    additionalContext: text,
  },
})

/**
 * The UserPromptSubmit answer that refuses the prompt, so no turn runs on it. Both harnesses read
 * this top-level block decision on UserPromptSubmit; it has not yet been measured from a live T3
 * child, so a harness that ignored it would run the prompt with no seat context.
 */
export const promptBlock = (reason) => ({ decision: 'block', reason })

/**
 * The Stop answer that refuses the stop and hands the reason back to the model as its next
 * instruction. Both harnesses hold the turn open on it until the model stops again.
 */
export const stopBlock = (reason) => ({ decision: 'block', reason })

/**
 * The Elicitation answer that declines an MCP server's request, so Claude Code shows no form or URL
 * dialog and the server receives a decline. Claude only: Codex has no Elicitation hook event.
 */
export const elicitationDecline = () => ({
  hookSpecificOutput: {
    hookEventName: 'Elicitation',
    action: 'decline',
  },
})

/**
 * Antigravity's PreToolUse answers. agy reads `{}` as a deny with an empty reason, ignores `ask`
 * under full-access, and blocks on a crash, a timeout or malformed stdout (measured on T3's bundled
 * cli-1.5.13, test/flow/fixtures/cp0/agy-pretooluse-cases.json), so an allow is always explicit and
 * every refusal is a deny.
 */
export const agyAllow = () => ({ decision: 'allow' })
export const agyDeny = (reason) => ({ decision: 'deny', reason })

/**
 * An Antigravity PreToolUse call as {toolName, toolInput, cwd}, or null when its tool name cannot
 * be read. agy sends the tool as `toolCall.name` and its arguments as `toolCall.args`, with a
 * `toolSummary` key added; a call with no args reads as `{}`. `cwd` is the agent's directory: the
 * payload's `cwd`, else the first of `workspacePaths`, else null. Never the hook process's own
 * directory, which agy sets to the folder holding hooks.json.
 */
export function agyToolCall(input) {
  const call = input?.toolCall
  if (typeof call?.name !== 'string' || call.name === '') return null
  const args = call.args ?? {}
  const dir = [input.cwd, input.workspacePaths?.[0]].find((path) => typeof path === 'string' && path !== '')
  return { toolName: call.name, toolInput: args, cwd: dir ?? null }
}

/**
 * The hook call on stdin, or null when there is nothing usable there.
 *
 * Every hook script in this directory opened with its own copy of this, in two different idioms,
 * and each one decided for itself what an unparseable body meant. Null is the one answer, and the
 * caller still decides: a guard exits 0 and blocks nothing, because refusing on a body this could
 * not read would turn a harness change into a session that cannot run commands.
 */
export async function readHookInput() {
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  try { return JSON.parse(raw) } catch { return null }
}

/** Extract every target path from Codex's apply_patch command envelope. */
export function applyPatchPaths(command) {
  // CRLF tolerated: stray \r must read as line endings, not as proof of tampering,
  // or one Windows-shaped envelope denies every edit in the session.
  const lines = String(command).split(/\r?\n/)
  const paths = []
  const begins = lines.filter((line) => line === '*** Begin Patch').length
  const ends = lines.filter((line) => line === '*** End Patch').length
  let malformed = begins !== 1 || ends !== 1 ||
    lines.indexOf('*** Begin Patch') >= lines.indexOf('*** End Patch')

  for (const line of lines) {
    const file = line.match(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/)
    const move = line.match(/^\*\*\* Move to: (.+)$/)
    if (file || move) {
      const path = (file || move)[1].trim()
      if (!path || path.includes('\0')) malformed = true
      else paths.push(path)
    } else if (/^\*\*\* /.test(line) && !/^\*\*\* (?:Begin Patch|End Patch|End of File)$/.test(line)) {
      // Every directive the grammar defines is handled above. Anything else styled as
      // a directive is a future or malformed one, and it must not carry an uninspected
      // path - so the whole envelope is refused, not just the line.
      malformed = true
    }
  }

  if (paths.length === 0) malformed = true
  return { paths: [...new Set(paths)], complete: !malformed }
}

/**
 * The models a Claude Code transcript records as serving one session: every assistant entry's
 * message.model, in first-seen order, from entries of sessionId whose timestamp is at or after
 * since (an ISO time; null reads every entry). '<synthetic>' marks a message Claude Code wrote
 * itself, not a model's, and is skipped. An entry that names another session is skipped, and one
 * whose session or time cannot be read is kept, so a model is never dropped on a guess. Empty when
 * the transcript is missing or unreadable, which a caller reads as no served model seen.
 * The entry shape (type, sessionId, timestamp, message.model) was read from Claude Code 2.1.288.
 */
export function transcriptModels(path, { sessionId, since = null } = {}) {
  if (typeof path !== 'string' || !isAbsolute(path)) return []
  let text
  try { text = readFileSync(path, 'utf8') } catch { return [] }
  const from = Date.parse(since)
  const models = []
  for (const line of text.split('\n')) {
    if (!line.includes('"assistant"')) continue
    let entry
    try { entry = JSON.parse(line) } catch { continue }
    if (entry?.type !== 'assistant') continue
    const model = entry.message?.model
    if (typeof model !== 'string' || model === '<synthetic>') continue
    if (typeof entry.sessionId === 'string' && typeof sessionId === 'string' && entry.sessionId !== sessionId) continue
    const at = Date.parse(entry.timestamp)
    if (Number.isFinite(from) && Number.isFinite(at) && at < from) continue
    if (!models.includes(model)) models.push(model)
  }
  return models
}
