#!/usr/bin/env node
// The child guard, one adapter for Claude and Codex.
//
//   child-guard.mjs pre <claude|codex>   PreToolUse, every tool: hold a delegated child, check a
//                                        parent's delegate_task, route a managed merge, refuse
//                                        T3's shell fallback to either tool
//   child-guard.mjs prompt codex         UserPromptSubmit: bind a Codex session whose task carries
//                                        the child marker
//
// Policy is lib/child-policy.mjs and lib/hook-policy.mjs, and lib/child-index.mjs says which
// session is a delegated child. This file reads the call, asks them, and answers in wire.mjs's
// shapes. It allows by printing nothing, and it exits 0 on every path.
//
// pre applies four rule sets:
//   - In a delegated child, childCallProblem. Claude reads the role from T3CODE_THREAD_ID, and
//     Codex from the session index the prompt hook wrote.
//   - In every other session, delegateTaskProblem on T3's delegate_task.
//   - In every other session, mergeToolDenialFor on T3's pull_request_merge, with the
//     directory taken from the call's cwd and the target from its `repository` argument.
//   - In every other session, acpCallProblem on a Bash command that names acp-mcp-call, T3's
//     shell route to its tools, which would carry either tool past the two rules above.
// A child's delegate_task or pull_request_merge is off its MCP allowlist and its acp-mcp-call is a
// model CLI, so the first rule set has already denied them and the other three never run in a child.
//
// Codex's write_stdin types into a shell that is already running, and the Bash group's guards
// never see it. So in every Codex session, child or not, stdinProblem puts its chars through the
// rules a Bash command gets: backlog, git, managed merge, publication and acp-mcp-call. The tool's
// hook name has not been read from a live payload, so any name ending in write_stdin is matched.
//
// The PreToolUse group matches every tool in every session, so the path an ordinary call takes is
// the cost every tool call pays. Outside a child, a call that is none of T3's two tools, a Bash
// command naming acp-mcp-call and Codex's write_stdin exits after stdin, one env read (Claude) or
// one existsSync (Codex), and one string test on a Bash command. The policy modules, and the
// node:child_process they bring, are imported only past that gate. The prompt path makes one
// string test for the marker and stops there without one. test/flow/smoke-child-guard.mjs holds
// both, so new work goes behind the gate.
//
// A body this cannot read exits open outside a child: a catch-all that failed closed would block
// every tool call after a harness change. In a child everything it cannot read or check is denied.
//
// A marked prompt ends bound, with the context that sets the orchestrator half aside, or refused.
// It is never let through unbound, because the session index is what makes every later tool call
// a child's. A marker that is not alone on line 1 binds nothing and gets no answer.

import { CHILD_CONTEXT, CHILD_MARKER, bindSession, delegatedThread, promptIsMarked, sessionIsBound, t3Tool } from '../../lib/child-index.mjs'
import { preToolDeny, promptBlock, promptContext, readHookInput } from './wire.mjs'

const [mode, host] = process.argv.slice(2)
const complain = (line) => process.stderr.write(`child-guard: ${line}\n`)
const answer = (value) => process.stdout.write(JSON.stringify(value))
const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function prompt(input) {
  if (!plainObject(input) || typeof input.prompt !== 'string' || !input.prompt.includes(CHILD_MARKER)) return
  if (!promptIsMarked(input.prompt)) return
  try {
    bindSession(input.session_id)
  } catch (error) {
    complain(`bind: ${error.message}`)
    return answer(promptBlock(`flow child: this prompt carries the ${CHILD_MARKER} marker, but the session could not be recorded as a delegated child, so the prompt is refused rather than run unheld. Check that flow's state directory is writable, then send the task again.`))
  }
  answer(promptContext(CHILD_CONTEXT))
}

async function pre(input) {
  const readable = plainObject(input)
  const child = host === 'claude' ? delegatedThread() : readable && sessionIsBound(input.session_id)
  const tool = readable ? t3Tool(host, input.tool_name) : null
  const parentCall = tool === 'delegate_task' || tool === 'pull_request_merge'
  const command = readable && input.tool_name === 'Bash' && plainObject(input.tool_input) ? input.tool_input.command : undefined
  const fallback = typeof command === 'string' && command.includes('acp-mcp-call')
  const stdin = host === 'codex' && readable && typeof input.tool_name === 'string' && input.tool_name.endsWith('write_stdin')
  if (!child && !parentCall && !fallback && !stdin) return

  try {
    let reason
    if (child && !readable) {
      reason = 'flow child: the tool call could not be read, so it is denied.'
    } else if (child) {
      const { childCallProblem } = await import('../../lib/child-policy.mjs')
      reason = childCallProblem({ host, toolName: input.tool_name, toolInput: input.tool_input })
    } else if (tool === 'delegate_task') {
      const { delegateTaskProblem } = await import('../../lib/child-policy.mjs')
      reason = delegateTaskProblem(input.tool_input)
    } else if (fallback) {
      const { acpCallProblem } = await import('../../lib/child-policy.mjs')
      reason = acpCallProblem({ host, command })
    } else if (tool === 'pull_request_merge') {
      const { mergeToolDenialFor } = await import('../../lib/hook-policy.mjs')
      reason = mergeToolDenialFor({ cwd: input.cwd, repository: plainObject(input.tool_input) ? input.tool_input.repository : undefined })
    }
    if (!reason && stdin) reason = await stdinProblem(input)
    if (reason) answer(preToolDeny(reason))
  } catch (error) {
    complain(`pre: ${error.message}`)
    answer(preToolDeny('flow: the child guard could not check this call, so it is denied.'))
  }
}

async function stdinProblem(input) {
  const chars = plainObject(input.tool_input) ? input.tool_input.chars : undefined
  if (typeof chars !== 'string' || chars === '') return null
  const { backlogProblem, gitProblem } = await import('../../lib/git-policy.mjs')
  const { mergeDenialFor, publishReason } = await import('../../lib/hook-policy.mjs')
  const { acpCallProblem } = await import('../../lib/child-policy.mjs')
  const registry = () => {
    const reason = publishReason(chars)
    return reason && `${reason} A hook cannot ask about text typed into a running shell, so publication through write_stdin is blocked. Run the publish as a command of its own.`
  }
  return backlogProblem(chars) ?? gitProblem(chars) ?? mergeDenialFor({ command: chars, cwd: input.cwd }) ?? registry() ?? acpCallProblem({ host, command: chars })
}

async function main() {
  if (!['claude', 'codex'].includes(host)) return complain(`expected host "claude" or "codex", got ${JSON.stringify(host)}`)
  if (mode === 'pre') return pre(await readHookInput())
  if (mode === 'prompt' && host === 'codex') return prompt(await readHookInput())
  complain(`expected "pre <claude|codex>" or "prompt codex", got ${JSON.stringify([mode, host].join(' '))}`)
}

await main()
