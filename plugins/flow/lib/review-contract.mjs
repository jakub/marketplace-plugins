// The review contract: what a reviewer is told (REVIEW_INSTRUCTION), the shape of one finding
// (FINDINGS_SCHEMA, BASIS) and the shape of the result file a reviewer writes (RESULT_SCHEMA). The
// marked block in claude/agents/reader.md is held byte for byte to REVIEW_INSTRUCTION by
// test/flow/smoke-review-check.mjs. The instruction names no SHAs and no answer format, because
// each brief pins its own refs and names its own result path. A result carries those refs back as
// `base` and `head`, and scripts/review-check.mjs reads it against RESULT_SCHEMA and the pinned
// diff and refuses one written for another range. This file imports nothing from the repository.

export const BASIS = ['reproduced', 'code-path', 'grounded-unresolved']
export const SEVERITY = ['critical', 'high', 'medium', 'low']

// Written in the subset Codex enforces for structured output: closed objects, every property
// required. Nothing checks a reviewer's reply against it on its own: scripts/review-check.mjs
// does, through RESULT_SCHEMA and validateResult, when the orchestrator runs it on the result file.
export const FINDINGS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['findings'],
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['severity', 'confidence', 'in_scope', 'title', 'file', 'line', 'detail', 'basis', 'probe'],
        properties: {
          severity: { type: 'string', enum: SEVERITY },
          confidence: { type: 'integer', minimum: 0, maximum: 100 },
          in_scope: { type: 'boolean' },
          title: { type: 'string' },
          file: { type: 'string' },
          line: { type: 'integer', minimum: 0 },
          detail: { type: 'string' },
          basis: { type: 'string', enum: BASIS },
          probe: {
            type: 'object',
            additionalProperties: false,
            required: ['command', 'observed'],
            properties: {
              command: { type: 'string' },
              observed: { type: 'string' },
            },
          },
        },
      },
    },
  },
}

export const REVIEW_INSTRUCTION = 'Act as an adversarial code reviewer and try to refute the change. Hunt for reachable correctness, security, concurrency and trust-boundary defects, never style or formatting, and read surrounding code and tests as needed. Never edit repository files; only write throwaway repro scripts and your result JSON inside the `.flow-scratch/` directory your brief names. Before reporting any runtime or behavior claim, test it against the real entry point with a command or scratch script in `.flow-scratch/` using realistic inputs a real caller can supply, never by calling internal helpers with impossible inputs or mocking away upstream guards. If your probe refutes the claim or shows an upstream guard blocks it, drop the claim; if a race or environment limit kept it inconclusive, use `grounded-unresolved` and state what blocked it. Each finding is a claim the orchestrator checks against the intended case your brief names. In `detail`, give the entry point, the input, who sends that input, the realistic precondition, and the consequence. Set `in_scope` to `true` only when reachable in the intended case under realistic preconditions, and `false` when it falls outside the intended case or needs convoluted, rare preconditions (report out-of-scope concerns with `in_scope: false` instead of dropping them silently, and never inflate their severity). Set `basis` to `reproduced` when your probe triggered it, `code-path` when you traced it statically without a runnable check, or `grounded-unresolved` when the code makes it credible but you could not settle it, and say what evidence is missing. Always fill `probe`: set `command` to the exact command you ran (empty string only when no runnable check applies) and `observed` to the output you saw or the specific reason no probe ran. Cite a repository-relative file and the first affected line in the new code. A decision your brief marks user-settled stands unless you bring new evidence: a materially different reachable path, a different consequence, a different broken obligation, or a refuted premise. Another reviewer repeating the same repro is not new evidence. An orchestrator call may also be challenged on its premise.'

const strings = { type: 'array', items: { type: 'string' } }

export const RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['base', 'head', 'findings', 'coverage'],
  properties: {
    base: { type: 'string' },
    head: { type: 'string' },
    findings: FINDINGS_SCHEMA.properties.findings,
    coverage: {
      type: 'object',
      additionalProperties: false,
      required: ['read', 'partial', 'unopened'],
      properties: { read: strings, partial: strings, unopened: strings },
    },
  },
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function check(schema, value, at, errors) {
  const types = [].concat(schema.type ?? [])
  const kind = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value
  if (types.length && !types.includes(kind) && !(kind === 'number' && types.includes('integer') && Number.isInteger(value))) {
    errors.push(`${at}: expected ${types.join(' or ')}`)
    return
  }
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${at}: not one of ${schema.enum.join(', ')}`)
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: below ${schema.minimum}`)
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${at}: above ${schema.maximum}`)
  }
  if (Array.isArray(value) && schema.items) value.forEach((item, i) => check(schema.items, item, `${at}[${i}]`, errors))
  if (isObject(value)) {
    for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) errors.push(`${at}: missing ${key}`)
    for (const [key, child] of Object.entries(value)) {
      if (schema.properties && Object.hasOwn(schema.properties, key)) check(schema.properties[key], child, `${at}.${key}`, errors)
      else if (schema.additionalProperties === false) errors.push(`${at}.${key}: not allowed`)
    }
  }
}

export function validateAgainst(schema, value) {
  const errors = []
  check(schema, value, '$', errors)
  return errors
}

export function validateResult(value) {
  const errors = validateAgainst(RESULT_SCHEMA, value)
  if (Array.isArray(value?.findings)) {
    value.findings.forEach((finding, i) => {
      if (!isObject(finding) || !isObject(finding.probe)) return
      if (finding.basis === 'reproduced' && typeof finding.probe.command === 'string' && finding.probe.command.trim() === '') {
        errors.push(`$.findings[${i}].probe.command: required when basis is reproduced`)
      }
      if (typeof finding.probe.observed === 'string' && finding.probe.observed.trim() === '') {
        errors.push(`$.findings[${i}].probe.observed: must record observed output or why no probe ran`)
      }
    })
  }
  return errors
}
