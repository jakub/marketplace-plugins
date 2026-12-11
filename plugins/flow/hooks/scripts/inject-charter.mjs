#!/usr/bin/env node
// Deliver the charter, across Claude Code, Codex and Antigravity.
//
//   inject-charter.mjs session <claude|codex|antigravity>    SessionStart: charter with principle headings
//   inject-charter.mjs subagent <claude|codex|antigravity>   SubagentStart (or Antigravity seat SessionStart): seat half
//
// A session T3's delegate_task started is a seat, not an orchestrator, so on Claude and Antigravity
// `session` gives that one the seat half instead. lib/child-index.mjs reads the role from
// T3CODE_THREAD_ID; a launched thread and a UI thread are orchestrators and get the whole file.
// Codex hooks never see the variable, so a Codex session always gets the whole file, and the
// prompt hook in child-guard.mjs sets the orchestrator half aside for a child.
//
// Claude Code caps one hook's output at 10,000 characters and swaps anything larger for a 2KB
// preview plus a file path. The session then runs on a fragment while the global CLAUDE.md's
// <flow-charter> presence check still passes. So an oversize charter is refused, never cut: the
// hook prints one HTML comment naming the size and no <flow-charter> tag, and the presence check
// fails where the human can see it. Codex and Antigravity read the same file, so they get the same
// refusal. Codex measures the additionalContextLimit in hooks/codex.json in tokens, at about four
// bytes each, so its 8000 for the session and 3000 for a seat hold the whole charter and the seat
// half with room. Antigravity's SessionStart expects a JSON `injectSteps` payload on stdout, and
// has no SubagentStart event, so a seat-only Antigravity setup registers `subagent antigravity`
// on SessionStart to deliver the seat half alone.
//
// On Claude, `Explore` and `fork` get no seat half: Explore only locates files, and fork already
// copies the session's context, charter included. Codex and Antigravity skip nothing.
//
// Both modes read stdin to its end before they answer. The host is still writing the event there,
// and Antigravity's SessionStart event carries the first prompt, so a hook that exits with it
// unread breaks the host's pipe. `session` uses nothing from the event and discards it unparsed.
//
// Always exits 0, with diagnostics on stderr: a failed hook costs the session or the seat its
// payload and fixes nothing. No process.exit(), which can cut stdout before the pipe drains.

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { seatPayload } from '../../lib/charter-payload.mjs'
import { delegatedThread } from '../../lib/child-index.mjs'
import { readHookInput } from './wire.mjs'

// A margin under the host's 10,000. smoke-charter.mjs fails at 9,500, so an edit that grows the
// charter trips the smoke before any session is refused.
const SESSION_CAP = 9_800
const CLAUDE_SKIPPED = ['Explore', 'fork']

const [mode, host] = process.argv.slice(2)
const complain = (line) => process.stderr.write(`inject-charter: ${line}\n`)
const antigravityStep = (text) => JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] })

function principleIndex(root) {
  const dir = resolve(root, 'principles')
  const entries = []
  let files
  try {
    files = readdirSync(dir).sort()
  } catch (error) {
    complain(error.message)
    return ''
  }
  for (const file of files) {
    if (!/^[a-z][a-z0-9-]*\.md$/.test(file)) continue
    try {
      const title = /^# (\S[^\r\n]*)/.exec(readFileSync(join(dir, file), 'utf8'))
      if (!title) complain(`missing principle heading in ${file}`)
      else entries.push(`- \`${file}\` ${title[1]}`)
    } catch (error) {
      complain(error.message)
    }
  }
  return entries.length ? `Read examples as needed in \`${dir}\`.\n\n${entries.join('\n')}` : ''
}

function readCharter() {
  // Each host exports its own root variable, and a process started from a Claude shell can inherit
  // a CLAUDE_PLUGIN_ROOT naming another install, so the declared host's variable wins (and
  // Antigravity never reads CLAUDE_PLUGIN_ROOT, falling back to this script's own checkout when
  // registered directly from ~/.gemini/config/hooks.json).
  const names = host === 'antigravity'
    ? ['PLUGIN_ROOT']
    : host === 'codex'
      ? ['PLUGIN_ROOT', 'CLAUDE_PLUGIN_ROOT']
      : ['CLAUDE_PLUGIN_ROOT', 'PLUGIN_ROOT']
  const root = names.map((name) => process.env[name]).find(Boolean) ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..')
  try {
    return readFileSync(join(root, 'charter', 'charter.md'), 'utf8')
      .replace('{{principles}}', () => principleIndex(root))
  } catch (error) {
    complain(`cannot read the charter under ${root}: ${error.message}`)
    return null
  }
}

function seatHalf(charter) {
  try {
    const text = seatPayload(charter)
    if (text.length <= SESSION_CAP) return text
    complain(`seat payload exceeds ${SESSION_CAP} characters`)
    return null
  } catch (error) {
    complain(error.message)
    return null
  }
}

async function main() {
  if (!['claude', 'codex', 'antigravity'].includes(host)) return complain(`expected host "claude", "codex" or "antigravity", got ${JSON.stringify(host)}`)
  if (mode === 'session') {
    for await (const _unread of process.stdin);
    const charter = readCharter()
    if (charter === null) return
    let text
    if (host !== 'codex' && delegatedThread()) text = seatHalf(charter)
    else if (charter.length <= SESSION_CAP) text = charter
    else text = `<!-- flow charter refused: charter/charter.md is ${charter.length} characters, over the ${SESSION_CAP} one SessionStart hook carries whole. This session runs without the charter. Tell the human. -->\n`
    if (text === null) return
    return process.stdout.write(host === 'antigravity' ? antigravityStep(text) : text)
  }
  if (mode === 'subagent') {
    // An unreadable body has no agent_type to skip, and a seat with no rules is worse than one
    // with the rules twice, so a broken read delivers.
    const event = await readHookInput()
    if (host === 'claude' && CLAUDE_SKIPPED.includes(event?.agent_type)) return
    const charter = readCharter()
    if (charter === null) return
    const additionalContext = seatHalf(charter)
    if (additionalContext === null) return
    if (host === 'antigravity') return process.stdout.write(antigravityStep(additionalContext))
    return process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext } }))
  }
  complain(`expected mode "session" or "subagent", got ${JSON.stringify(mode)}`)
}

await main()
