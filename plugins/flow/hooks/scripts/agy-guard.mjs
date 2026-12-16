#!/usr/bin/env node
// The Antigravity (agy) guard: flow's one PreToolUse adapter on agy, registered once in the plugin
// root's hooks.json with matcher `*`. Claude and Codex run one script per rule set; agy runs them
// all here, in one process, because every agy hook is a process on every tool call.
//
// It reads agy's call through wire.mjs's agyToolCall and asks the policy modules:
//   - In a delegated child (lib/child-index.mjs's delegatedThread, an env read), childCallProblem
//     from lib/child-policy.mjs. A child's delegate_task and pull_request_merge are off its MCP
//     allowlist, so the parent and merge-tool rules below never run in a child.
//   - Outside a child, delegateTaskProblem on T3's delegate_task, mergeToolDenialFor on T3's
//     pull_request_merge, resolveT3ToolCall on T3's tool_call, and resolveMcpCall on call_mcp_tool
//     so lazy-loaded T3 MCP calls get the same delegate_task and pull_request_merge rules.
//   - In every session, on the text a call hands a shell (child-policy's shellText: run_command's
//     CommandLine, and the Input that manage_task's send_input or send_command_input writes to a
//     running task): the backlog and git rules (lib/git-policy.mjs), the managed-repo merge rule
//     and registry publication (lib/hook-policy.mjs), and acpCallProblem when the text names
//     acp-mcp-call, T3's shell route to its tools. Publication is denied where Claude asks,
//     because agy runs an `ask` with no prompt under full-access.
//   - In every session, protected files on the path a file-writing tool names (EDITS below; Path,
//     TargetFile or AbsolutePath).
// The first reason found is the answer.
//
// The repository a merge rule reads is the agent's directory from the payload (`cwd`, else
// `workspacePaths[0]`), never process.cwd(): agy runs a plugin's hooks in the plugin directory.
// A call that names neither is denied only where that directory is needed: T3's
// pull_request_merge, and shell text that looks like a merge.
//
// It prints exactly one answer on every path, wire.mjs's agyAllow or agyDeny, and never `{}`,
// which agy reads as a deny with no reason. agy already blocks a call whose hook crashes, times
// out or prints something it cannot parse (test/flow/fixtures/cp0/agy-pretooluse-cases.json), but
// this script says so itself: everything, module loading included, runs inside one try, and an
// error is a deny that names it. A call it cannot read is denied too, unlike Claude's catch-all,
// because agy fails closed on its own hooks and an allow here would be the only open path.
//
// A call that is no child's and is no shell, edit or call_mcp_tool call and none of T3's guarded
// tools is allowed after stdin and one env read, with no policy module loaded.

const SHELLS = new Set(['run_command', 'manage_task', 'send_command_input'])
const EDITS = new Set(['write_file', 'edit_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content'])
const MCP_CALL = 'call_mcp_tool'
const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const NO_DIRECTORY = 'flow: agy named no working directory for this call (no cwd and no workspacePaths), so it cannot be checked against .flow/managed and is denied.'

async function decide(input) {
  const { agyToolCall } = await import('./wire.mjs')
  const { delegatedThread, t3Tool } = await import('../../lib/child-index.mjs')
  const call = agyToolCall(input)
  if (call === null) return 'flow: agy sent a tool call whose name could not be read, so it is denied.'
  const { toolName, toolInput, cwd } = call
  const child = delegatedThread()
  const tool = t3Tool('antigravity', toolName)
  const shell = SHELLS.has(toolName)
  const edit = EDITS.has(toolName)
  if (!child && !shell && !edit && toolName !== MCP_CALL && tool !== 'delegate_task' && tool !== 'pull_request_merge' && tool !== 'tool_call') return null

  if (child) {
    const { childCallProblem } = await import('../../lib/child-policy.mjs')
    const reason = childCallProblem({ host: 'antigravity', toolName, toolInput })
    if (reason) return reason
  } else if (tool === 'delegate_task') {
    const { delegateTaskProblem } = await import('../../lib/child-policy.mjs')
    return delegateTaskProblem(toolInput)
  } else if (tool === 'pull_request_merge') {
    if (cwd === null) return NO_DIRECTORY
    const { mergeToolDenialFor } = await import('../../lib/hook-policy.mjs')
    return mergeToolDenialFor({ cwd, repository: plainObject(toolInput) ? toolInput.repository : undefined })
  } else if (tool === 'tool_call' || toolName === MCP_CALL) {
    const { delegateTaskProblem, resolveMcpCall, resolveT3ToolCall } = await import('../../lib/child-policy.mjs')
    const resolved = tool === 'tool_call' ? resolveT3ToolCall(toolInput) : resolveMcpCall(toolInput)
    if (resolved.error) return resolved.error
    if (resolved.tool === 'delegate_task') return delegateTaskProblem(resolved.args)
    if (resolved.tool === 'pull_request_merge') {
      if (!plainObject(resolved.args)) return 'flow: this `pull_request_merge` call\'s arguments could not be read, so it is denied.'
      if (cwd === null) return NO_DIRECTORY
      const { mergeToolDenialFor } = await import('../../lib/hook-policy.mjs')
      return mergeToolDenialFor({ cwd, repository: resolved.args.repository })
    }
    return null
  }
  if (shell) return shellProblem(toolName, toolInput, cwd)
  if (edit) return editProblem(toolInput)
  return null
}

async function shellProblem(toolName, toolInput, cwd) {
  const { acpCallProblem, shellText } = await import('../../lib/child-policy.mjs')
  const command = shellText('antigravity', toolName, toolInput)
  if (command === undefined) return null
  if (command === null) return `flow: agy sent a ${toolName} call without an inspectable ${toolName === 'run_command' ? 'CommandLine' : 'Input'}, so it is denied.`
  const { backlogProblem, gitProblem } = await import('../../lib/git-policy.mjs')
  const { looksLikeMerge, mergeDenialFor, publishReason } = await import('../../lib/hook-policy.mjs')
  const merge = () => (cwd !== null ? mergeDenialFor({ command, cwd }) : looksLikeMerge(command) ? NO_DIRECTORY : null)
  const registry = () => {
    const reason = publishReason(command)
    return reason && `${reason} agy runs a hook's ask with no prompt under full-access, so publication from a session is blocked.\n` +
      'Registry publication stays manual. Ask the human to run the publish command in their own terminal after they check the version number and the package contents.'
  }
  return backlogProblem(command) ?? gitProblem(command) ?? merge() ?? registry() ?? acpCallProblem({ host: 'antigravity', command })
}

async function editProblem(toolInput) {
  const path = plainObject(toolInput) ? [toolInput.Path, toolInput.TargetFile, toolInput.AbsolutePath].find((value) => typeof value === 'string' && value !== '') : undefined
  if (path === undefined) return 'flow: agy sent a file write without an inspectable Path, so it is denied.'
  const { protectedFileReason } = await import('../../lib/hook-policy.mjs')
  return protectedFileReason(path)
}

let answer
try {
  const { agyAllow, agyDeny, readHookInput } = await import('./wire.mjs')
  const reason = await decide(await readHookInput())
  answer = reason ? agyDeny(reason) : agyAllow()
} catch (error) {
  // agyDeny's shape written out, because wire.mjs may be the module that failed to load.
  answer = { decision: 'deny', reason: `flow: agy-guard could not check this call (${String(error?.message ?? error).slice(0, 300)}), so it is denied.` }
}
process.stdout.write(JSON.stringify(answer))
