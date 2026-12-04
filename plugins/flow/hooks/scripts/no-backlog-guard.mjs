#!/usr/bin/env node
// no-backlog guard: the Claude and Codex adapter over lib/git-policy.mjs, which blocks
// `gh issue create` outside the FLOW_SANCTION=prep and FLOW_SANCTION=land lanes.
// PreToolUse protocol: read tool call JSON on stdin; deny via hookSpecificOutput JSON.

import { backlogProblem } from '../../lib/git-policy.mjs'
import { preToolDeny, readHookInput } from './wire.mjs'

// An unparseable body is the harness's problem, not a policy breach: never block on our own bug.
const input = await readHookInput()
const reason = backlogProblem(input?.tool_input?.command || '')
if (reason) process.stdout.write(JSON.stringify(preToolDeny(reason)))
