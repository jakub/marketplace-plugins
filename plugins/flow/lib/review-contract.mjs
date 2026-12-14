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
        required: ['severity', 'in_scope', 'title', 'file', 'line', 'obligation', 'trigger', 'impact', 'basis', 'probe'],
        properties: {
          severity: { type: 'string', enum: SEVERITY },
          in_scope: { type: 'boolean' },
          title: { type: 'string' },
          file: { type: 'string' },
          line: { type: 'integer', minimum: 0 },
          obligation: { type: 'string' },
          trigger: { type: 'string' },
          impact: { type: 'string' },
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

export const REVIEW_INSTRUCTION = `Act as an adversarial code reviewer. Try to refute the change against the original requirement and supported behavior. Review the pinned diff and follow callers and guards as needed. Keep the repository unchanged. Write only throwaway probes and the result JSON inside the assigned \`.flow-scratch/\`.

Report a defect once, at the first affected line in the new code. Group manifestations of one cause. Leave out preferences, speculative hardening, unrelated older bugs and suggestions to strengthen adequate tests. A missing check matters when a required claim could pass while broken. If you can reproduce a quirk, ask who would be worse off if it shipped. Omit it if you can name neither a practical harm nor a violated requirement. A clean review can have zero findings.

For each finding, give the broken promise and its source in \`obligation\`. In \`trigger\`, trace the real entry point, input, permissions and event order through the guards. Say whether a stock client suffices, another actor must participate or a modified client is required. In \`impact\`, say what the user experiences, whether bad state persists or only appears on screen, and what recovery costs. Base severity on that consequence. Set \`in_scope\` for a credible path in the intended case. Flag genuine boundary concerns outside it separately with \`in_scope: false\`. Ordinary retries, concurrency and sleep count even when the timing is rare.

Probe runtime claims through the real entry point on the pinned head. Drop claims refuted by the probe or an upstream guard. Record the exact command and observed result in \`probe\`. Use \`reproduced\` only for a demonstrated failure, \`code-path\` for a decisive static trace, or \`grounded-unresolved\` for a credible but unsettled claim. If no command ran, leave it empty and explain why in \`observed\`. Identify missing evidence. A blocked check alone is no finding.

On another pass, check the fixes and newly exposed failures. Reopen a prior disposition only with a different reachable path, consequence, obligation or refuted premise. A repeated vote changes nothing.`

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

// A missing feature may have no changed line. Keep these obligations separate from findings
// and path coverage, even when the same reviewer does both jobs.
const verdict = { type: 'string', enum: ['met', 'partial', 'missing', 'violated', 'unverified', 'out-of-scope'] }
const nonblank = { type: 'string', pattern: '\\S' }
const rows = (fields) => {
  const properties = { ...fields, verdict, evidence: nonblank }
  return {
    type: 'array',
    items: { type: 'object', additionalProperties: false, required: Object.keys(properties), properties },
  }
}

export const CONFORMANCE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['base', 'head', 'acDigest', 'criteria', 'decisions'],
  properties: {
    base: nonblank, head: nonblank, acDigest: nonblank,
    criteria: rows({ id: nonblank }),
    decisions: rows({ source: nonblank, obligation: nonblank }),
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
  if (schema.pattern && typeof value === 'string' && !new RegExp(schema.pattern).test(value)) errors.push(`${at}: must not be blank`)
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

export function validateConformance(value) {
  const errors = []
  check(CONFORMANCE_SCHEMA, value, '$', errors)
  return errors
}

export function validateResult(value) {
  const errors = []
  check(RESULT_SCHEMA, value, '$', errors)
  if (Array.isArray(value?.findings)) {
    value.findings.forEach((finding, i) => {
      if (!isObject(finding)) return
      for (const field of ['obligation', 'trigger', 'impact']) {
        if (typeof finding[field] === 'string' && !finding[field].trim()) errors.push(`$.findings[${i}].${field}: must not be blank`)
      }
      if (!isObject(finding.probe)) return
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
