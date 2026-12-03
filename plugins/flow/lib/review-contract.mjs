// The review contract: what a reviewer is told (REVIEW_INSTRUCTION), the shape of one finding
// (FINDINGS_SCHEMA, BASIS) and the shape of the result file a reviewer writes (RESULT_SCHEMA). The
// marked block in claude/agents/reader.md is held byte for byte to REVIEW_INSTRUCTION by
// test/flow/smoke-review-check.mjs. The instruction names no SHAs and no answer format, because
// each brief pins its own refs and names its own result path. A result carries those refs back as
// `base` and `head`, and scripts/review-check.mjs reads it against RESULT_SCHEMA and the pinned
// diff and refuses one written for another range. This file imports nothing from the repository.

export const BASIS = ['reproduced', 'code-path', 'grounded-unresolved']

// Written in the subset Codex enforces for structured output: closed objects, every property
// required. Nothing checks a reviewer's reply against it on its own: scripts/review-check.mjs
// does, through RESULT_SCHEMA, when the orchestrator runs it on the result file.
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
        required: ['severity', 'confidence', 'title', 'file', 'line', 'detail', 'basis'],
        properties: {
          severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
          confidence: { type: 'integer', minimum: 0, maximum: 100 },
          title: { type: 'string' },
          file: { type: 'string' },
          line: { type: 'integer', minimum: 0 },
          detail: { type: 'string' },
          basis: { type: 'string', enum: BASIS },
        },
      },
    },
  },
}

export const REVIEW_INSTRUCTION = 'Act as an adversarial code reviewer and try to refute the change. Hunt for reachable correctness, security, concurrency and trust-boundary defects, never style or formatting, and read surrounding code and tests as needed. Do not edit files. Each finding is a claim the orchestrator checks against the intended case your brief names. In `detail`, give the entry point, the input, who sends that input, and the consequence. Set `basis` to `reproduced` when you ran it, `code-path` when you traced it through the code, or `grounded-unresolved` when the code makes it credible but you could not settle it, and then say what evidence is missing. If a concern falls outside the intended case, report it and say so instead of leaving it out. Cite a repository-relative file and the first affected line in the new code. A decision your brief marks user-settled stands unless you bring new evidence: a materially different reachable path, a different consequence, a different broken obligation, or a refuted premise. Another reviewer repeating the same repro is not new evidence. An orchestrator call may also be challenged on its premise.'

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

export const validateResult = (value) => validateAgainst(RESULT_SCHEMA, value)
