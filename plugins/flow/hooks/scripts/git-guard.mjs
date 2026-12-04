#!/usr/bin/env node
// git guard: the Claude and Codex adapter over lib/git-policy.mjs, which holds the charter's git
// rules and why each exists. One script, registered on both hosts.
//
// PreToolUse protocol: read tool call JSON on stdin; deny via hookSpecificOutput JSON.
// An unparseable body is the harness's problem, not a policy breach: never block on our own
// bug, and never block on a body this could not read.

import { gitProblem } from '../../lib/git-policy.mjs'
import { preToolDeny, readHookInput } from './wire.mjs'

const input = await readHookInput()
const reason = gitProblem(input?.tool_input?.command || '')
if (reason) process.stdout.write(JSON.stringify(preToolDeny(reason)))
