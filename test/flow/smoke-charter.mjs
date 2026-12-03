#!/usr/bin/env node
// Charter delivery, through the real hook script and the real hook registrations: the session
// gets the whole charter under one hook's cap or a refusal with no tag, a delegated T3 child's
// session gets the seat half on Claude and Antigravity, every seat gets the same seat half, Claude
// skips Explore and fork, and a broken charter never fails a hook.
// Run: node test/flow/smoke-charter.mjs

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SEAT_MARKER, seatPayload } from '../../plugins/flow/lib/charter-payload.mjs'

// This suite runs inside delegated T3 children, whose environment names a child thread, and every
// session hook spawned below would then deliver the seat half. A case that wants the role sets it.
delete process.env.T3CODE_THREAD_ID

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugins', 'flow')
const CAP = 9_500
const charter = readFileSync(join(ROOT, 'charter', 'charter.md'), 'utf8')
const scratch = mkdtempSync(join(tmpdir(), 'flow-smoke-charter-'))
let checks = 0
const ok = (line) => { checks += 1; console.log(`  ok: ${line}`) }

const inject = (args, { input = '', env = { CLAUDE_PLUGIN_ROOT: ROOT, PLUGIN_ROOT: ROOT } } = {}) => {
  const run = spawnSync(process.execPath, [join(ROOT, 'hooks', 'scripts', 'inject-charter.mjs'), ...args], {
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: '', PLUGIN_ROOT: '', ...env }, input, encoding: 'utf8',
  })
  assert.equal(run.status, 0, `inject-charter ${args.join(' ')} exited ${run.status}: ${run.stderr}`)
  return run
}
const rootWith = (name, text) => {
  mkdirSync(join(scratch, name, 'charter'), { recursive: true })
  writeFileSync(join(scratch, name, 'charter', 'charter.md'), text)
  return join(scratch, name)
}
const seatOf = (stdout) => JSON.parse(stdout).hookSpecificOutput
const agyMessageOf = (stdout) => {
  const parsed = JSON.parse(stdout)
  assert.equal(parsed.injectSteps?.length, 1, 'antigravity injects exactly one step')
  return parsed.injectSteps[0]?.systemMessage?.systemMessage
}

try {
  assert.equal(charter.split('\n').filter((line) => line.trimEnd() === SEAT_MARKER).length, 1)
  ok('the charter carries exactly one seat marker')

  // The issue's routing lines. Each routing check reports why a text fails, so the controls below
  // can prove that reverting either line, or the whole file to its pre-plans form, is caught.
  const SHOW_LINE = 'When reporting to the user, show visuals instead of prose: chart compared numbers, diagram structural code changes, and screenshot UI changes. Pick the tier with `plans:show` if installed, or sketch inline.'
  const OLD_SHOW_LINE = 'When structure or visuals beat prose, pick a tier with `plans:show` if installed, else sketch.'
  const KEEP_TAIL = 'Publish HTML, screenshots, videos, and large image sets with `plans:publish --keep` and note that the link is tailnet-only.'
  const routingFailures = (text) => {
    const lines = text.split('\n').map((line) => line.trimEnd())
    return [
      !lines.includes(SHOW_LINE) && 'the plans:show sentence is missing',
      !lines.some((line) => line.endsWith(KEEP_TAIL)) && 'the plans:publish --keep line is missing',
      text.includes('the artifact publisher') && 'the artifact publisher still appears',
    ].filter(Boolean)
  }
  assert.deepEqual(routingFailures(charter), [], 'the charter lost a plans routing line')
  ok('the charter routes visuals through plans:show and keeps through plans:publish --keep, and never names the artifact publisher')

  const reverted = {
    'the show line': charter.replace(SHOW_LINE, 'When structure or visuals beat prose, publish HTML through the artifact publisher and hand back the URL.'),
    'the show line, back to its pre-#54 wording': charter.replace(SHOW_LINE, OLD_SHOW_LINE),
    'the keep line': charter.replace(KEEP_TAIL, "Publish HTML, screenshots, videos, and large image sets with the artifact publisher's `--keep` and say the link is tailnet-only."),
  }
  for (const [name, text] of Object.entries(reverted)) {
    assert.notEqual(text, charter, `the control for ${name} changed nothing`)
    assert.notDeepEqual(routingFailures(text), [], `reverting ${name} still passed the routing checks`)
  }
  ok('reverting either routing line, in memory, fails the routing checks')

  // The base blob is read from git at run time, so a tree without history skips only this control.
  const base = spawnSync('git', ['-C', ROOT, 'show', 'bfd53e8:./charter/charter.md'], { encoding: 'utf8' })
  if (base.status === 0 && base.stdout.includes(SEAT_MARKER)) {
    assert.notDeepEqual(routingFailures(base.stdout), [], 'the bfd53e8 charter passed the routing checks')
    ok('the pre-plans charter at bfd53e8 fails the routing checks')
  } else {
    console.log('  skip: the bfd53e8 negative control needs that commit in git history, and this tree has none')
  }

  for (const host of ['claude', 'codex']) {
    const { stdout } = inject(['session', host])
    assert.equal(stdout, charter, `the ${host} session payload is not the charter verbatim`)
    assert.ok(stdout.startsWith('<flow-charter>'), `the ${host} session payload does not open with the tag`)
    assert.ok(stdout.length <= CAP, `the ${host} session payload is ${stdout.length} characters, over ${CAP}`)
    ok(`a ${host} session gets the whole charter, ${stdout.length} characters, under ${CAP}`)
  }
  {
    const text = agyMessageOf(inject(['session', 'antigravity']).stdout)
    assert.equal(text, charter, 'the antigravity session payload is not the charter verbatim')
    assert.ok(text.startsWith('<flow-charter>'), 'the antigravity session payload does not open with the tag')
    assert.ok(text.length <= CAP, `the antigravity session payload is ${text.length} characters, over ${CAP}`)
    ok(`an antigravity session gets the whole charter in injectSteps, ${text.length} characters, under ${CAP}`)
  }

  // The role split. T3 sets T3CODE_THREAD_ID per spawned process, and Codex hooks never see it.
  {
    const seatHalf = seatPayload(charter)
    const roots = { CLAUDE_PLUGIN_ROOT: ROOT, PLUGIN_ROOT: ROOT }
    const session = (host, thread, env = roots) => {
      const { stdout, stderr } = inject(['session', host], { env: thread === undefined ? env : { ...env, T3CODE_THREAD_ID: thread } })
      return { text: host === 'antigravity' && stdout !== '' ? agyMessageOf(stdout) : stdout, stderr }
    }
    const CHILD = 'thread:delegated-task:command%3Amcp%3A00000000-0000-4000-8000-000000000006%3Adelegate-task%3A00000000-0000-4000-8000-000000000007'
    const ORCHESTRATORS = {
      'a launched thread': 'mcp:launch:0123456789abcdef',
      'a launched thread named by a UUID': 'mcp:00000000-0000-4000-8000-000000000004',
      'a UI thread': '00000000-0000-4000-8000-000000000002',
      'no thread id': undefined,
      'an empty thread id': '',
      'a thread id that only contains the child prefix': `mcp:${CHILD}`,
    }
    for (const host of ['claude', 'antigravity']) {
      const child = session(host, CHILD).text
      assert.equal(child, seatHalf, `a delegated ${host} child's session did not get seatPayload() verbatim`)
      assert.ok(child.startsWith('<flow-charter scope="seat">') && !child.includes('## Orchestration') && child.includes('## Seat Contract'))
      for (const [what, thread] of Object.entries(ORCHESTRATORS)) {
        assert.equal(session(host, thread).text, charter, `${what} on ${host} did not get the whole charter`)
      }
      ok(`on ${host}, a thread:delegated-task: session gets the seat half, and a launched thread, a UI thread and a session with no thread id get the whole charter`)
    }
    for (const [what, thread] of Object.entries({ 'a delegated child': CHILD, ...ORCHESTRATORS })) {
      assert.equal(session('codex', thread).text, charter, `${what} on codex did not get the whole charter`)
    }
    ok('on codex, every session gets the whole charter, whatever T3CODE_THREAD_ID says')

    const twoMarkers = rootWith('child-two-markers', charter.replace(SEAT_MARKER, `${SEAT_MARKER}\n${SEAT_MARKER}`))
    for (const host of ['claude', 'antigravity']) {
      const broken = session(host, CHILD, { CLAUDE_PLUGIN_ROOT: twoMarkers, PLUGIN_ROOT: twoMarkers })
      assert.equal(broken.text, '', `a delegated ${host} child got a payload from a charter with two markers`)
      assert.match(broken.stderr, /exactly one seat-rules marker/)
    }
    ok('a delegated child\'s session with a broken charter exits 0 with empty stdout and a stderr diagnostic')
  }

  for (const [file, variable, host] of [['claude.json', 'CLAUDE_PLUGIN_ROOT', 'claude'], ['codex.json', 'PLUGIN_ROOT', 'codex']]) {
    const { hooks } = JSON.parse(readFileSync(join(ROOT, 'hooks', file), 'utf8'))
    const commands = (event) => (hooks[event] ?? []).flatMap((group) => group.hooks.map((hook) => hook.command))
      .filter((command) => command.includes('inject-charter.mjs'))
    assert.deepEqual(commands('SessionStart'), [`node "\${${variable}}/hooks/scripts/inject-charter.mjs" session ${host}`])
    assert.deepEqual(commands('SubagentStart'), [`node "\${${variable}}/hooks/scripts/inject-charter.mjs" subagent ${host}`])
    ok(`hooks/${file} registers one session and one subagent charter hook`)
  }

  // Codex keys a hook's trust by its position and hashes its command string, so a group inserted
  // ahead of these, or an edited command, silently untrusts a hook a human already trusted. This
  // table is literal, copied from hooks/codex.json before the seat guard was added, and is never
  // regenerated from the file: a new group goes after these, never between them.
  const CODEX_TRUSTED = {
    'PreToolUse:0:0': 'node "${PLUGIN_ROOT}/hooks/scripts/no-backlog-guard.mjs"',
    'PreToolUse:0:1': 'node "${PLUGIN_ROOT}/hooks/scripts/git-guard.mjs"',
    'PreToolUse:0:2': 'node "${PLUGIN_ROOT}/hooks/scripts/publish-guard-codex.mjs"',
    'PreToolUse:1:0': 'node "${PLUGIN_ROOT}/hooks/scripts/protect-files-codex.mjs"',
    'SessionStart:0:0': 'node "${PLUGIN_ROOT}/hooks/scripts/inject-charter.mjs" session codex',
    'SessionStart:1:0': 'node "${PLUGIN_ROOT}/scripts/install-delegate.mjs" install',
    'SubagentStart:0:0': 'node "${PLUGIN_ROOT}/hooks/scripts/inject-charter.mjs" subagent codex',
  }
  const codexHooks = JSON.parse(readFileSync(join(ROOT, 'hooks', 'codex.json'), 'utf8')).hooks
  for (const [key, command] of Object.entries(CODEX_TRUSTED)) {
    const [event, group, handler] = key.split(':')
    assert.equal(codexHooks[event]?.[Number(group)]?.hooks?.[Number(handler)]?.command, command, `hooks/codex.json moved or changed ${key}`)
  }
  assert.equal(codexHooks.PreToolUse[0].matcher, 'Bash')
  assert.equal(codexHooks.PreToolUse[1].matcher, 'apply_patch|Edit|Write')
  assert.equal(codexHooks.PreToolUse[0].hooks.length, 3)
  ok(`hooks/codex.json keeps all ${Object.keys(CODEX_TRUSTED).length} trusted hooks at their positions with their command strings`)

  // Codex caps a hook's additionalContext by this limit, in tokens; the seat context inlines the
  // answer schema while the whole context stays within 6000 bytes, which no tokenizer counts as
  // more than 6000 tokens, so the prompt hook asks for more than the default.
  const promptLimit = { claude: {}, codex: { additionalContextLimit: 6000 } }
  for (const [file, variable, host, matcher] of [['claude.json', 'CLAUDE_PLUGIN_ROOT', 'claude', '*'], ['codex.json', 'PLUGIN_ROOT', 'codex', '.*']]) {
    const { hooks } = JSON.parse(readFileSync(join(ROOT, 'hooks', file), 'utf8'))
    const command = (mode) => `node "\${${variable}}/hooks/scripts/seat-guard.mjs" ${mode} ${host}`
    const seatGroups = (event) => (hooks[event] ?? []).filter((group) => group.hooks.some((hook) => hook.command.includes('seat-guard.mjs')))
    const pre = hooks.PreToolUse.at(-1)
    assert.deepEqual(seatGroups('PreToolUse'), [pre], `hooks/${file}: the seat guard is not the last PreToolUse group alone`)
    assert.deepEqual(pre, { matcher, hooks: [{ type: 'command', command: command('pre'), timeout: 10 }] })
    assert.deepEqual(hooks.UserPromptSubmit, [{ hooks: [{ type: 'command', command: command('prompt'), timeout: 10, ...promptLimit[host] }] }])
    assert.deepEqual(hooks.Stop, [{ hooks: [{ type: 'command', command: command('stop'), timeout: 30 }] }])
    for (const event of Object.keys(hooks).filter((name) => !['PreToolUse', 'UserPromptSubmit', 'Stop'].includes(name))) {
      assert.deepEqual(seatGroups(event), [], `hooks/${file} registers the seat guard on ${event}`)
    }
    ok(`hooks/${file} registers the seat guard as the last PreToolUse group, matcher ${JSON.stringify(matcher)}, on UserPromptSubmit${host === 'codex' ? ' with a 6000-token context limit' : ''}, and on Stop with a 30 s timeout`)
  }

  // The elicitation guard is Claude-only: Codex 0.164.0 has no Elicitation event, so it registers nowhere in codex.json.
  const claudeHooks = JSON.parse(readFileSync(join(ROOT, 'hooks', 'claude.json'), 'utf8')).hooks
  assert.deepEqual(claudeHooks.Elicitation, [{ hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/scripts/elicitation-guard.mjs"', timeout: 5 }] }])
  assert.equal(codexHooks.Elicitation, undefined, 'hooks/codex.json registers an Elicitation event')
  for (const [file, hooks] of [['claude.json', claudeHooks], ['codex.json', codexHooks]]) {
    for (const event of Object.keys(hooks).filter((name) => file === 'codex.json' || name !== 'Elicitation')) {
      const found = (hooks[event] ?? []).some((group) => group.hooks.some((hook) => hook.command.includes('elicitation-guard.mjs')))
      assert.equal(found, false, `hooks/${file} registers the elicitation guard on ${event}`)
    }
  }
  ok('hooks/claude.json registers the elicitation guard on Elicitation alone, with no matcher; hooks/codex.json registers none')

  const seat = seatPayload(charter)
  for (const host of ['claude', 'codex']) {
    for (const input of [JSON.stringify({ agent_type: 'general-purpose' }), '{']) {
      const answer = seatOf(inject(['subagent', host], { input }).stdout)
      assert.equal(answer.hookEventName, 'SubagentStart')
      assert.equal(answer.additionalContext, seat, `a ${host} seat did not get seatPayload() verbatim`)
    }
  }
  for (const input of [JSON.stringify({ conversationId: 'conv-1', hookEventName: 'SessionStart' }), '{', '']) {
    assert.equal(agyMessageOf(inject(['subagent', 'antigravity'], { input }).stdout), seat, 'an antigravity seat did not get seatPayload() verbatim')
  }
  assert.ok(seat.startsWith('<flow-charter scope="seat">') && seat.endsWith('</flow-charter>\n') && !seat.includes('## Hosts'))
  // Read off the file here rather than through seatPayload(), so a helper that drops a section
  // cannot pass: everything below the marker, less the whole-file closing tag, arrives verbatim.
  const below = charter.slice(charter.indexOf(SEAT_MARKER) + SEAT_MARKER.length).trim().replace(/<\/flow-charter>$/, '').trim()
  assert.ok(below.includes('## Rules of Engagement') && below.includes('## Seat Contract'), 'the seat half lost a heading this smoke expects')
  assert.ok(seat.includes(`\n${below}\n</flow-charter>\n`), 'the seat payload is not the whole charter below the marker')
  ok('a seat on any host gets seatPayload(), the whole half below the marker, even from an unreadable body')

  for (const agent_type of ['Explore', 'fork']) {
    const input = JSON.stringify({ agent_type })
    assert.equal(inject(['subagent', 'claude'], { input }).stdout, '', `Claude handed ${agent_type} the seat half`)
    assert.equal(seatOf(inject(['subagent', 'codex'], { input }).stdout).additionalContext, seat, `Codex skipped ${agent_type}`)
    assert.equal(agyMessageOf(inject(['subagent', 'antigravity'], { input }).stdout), seat, `Antigravity skipped ${agent_type}`)
  }
  ok('Explore and fork are skipped on Claude and delivered on Codex and Antigravity')

  const elsewhere = join(scratch, 'no-such-root')
  assert.equal(inject(['session', 'codex'], { env: { PLUGIN_ROOT: ROOT, CLAUDE_PLUGIN_ROOT: elsewhere } }).stdout, charter)
  assert.equal(inject(['session', 'claude'], { env: { CLAUDE_PLUGIN_ROOT: ROOT, PLUGIN_ROOT: elsewhere } }).stdout, charter)
  assert.equal(agyMessageOf(inject(['subagent', 'antigravity'], { env: { CLAUDE_PLUGIN_ROOT: elsewhere } }).stdout), seat)
  ok('each host reads its own root variable first, and antigravity ignores CLAUDE_PLUGIN_ROOT')

  const oversize = rootWith('oversize', `${charter}\n${'x'.repeat(Math.max(1, 9_800 - charter.length + 1))}\n`)
  for (const host of ['claude', 'codex']) {
    const { stdout } = inject(['session', host], { env: { CLAUDE_PLUGIN_ROOT: oversize, PLUGIN_ROOT: oversize } })
    assert.match(stdout, /^<!-- flow charter refused: charter\/charter\.md is \d+ characters, over the 9800 /)
    assert.ok(!stdout.includes('<flow-charter'), `the ${host} refusal still carries a charter tag`)
  }
  {
    const text = agyMessageOf(inject(['session', 'antigravity'], { env: { PLUGIN_ROOT: oversize } }).stdout)
    assert.match(text, /^<!-- flow charter refused: charter\/charter\.md is \d+ characters, over the 9800 /)
    assert.ok(!text.includes('<flow-charter'), 'the antigravity refusal still carries a charter tag')
  }
  ok('a charter over 9,800 characters is refused with one comment and no tag, on all hosts')

  const broken = rootWith('two-markers', charter.replace(SEAT_MARKER, `${SEAT_MARKER}\n${SEAT_MARKER}`))
  const run = inject(['subagent', 'claude'], { input: '{}', env: { CLAUDE_PLUGIN_ROOT: broken } })
  assert.equal(run.stdout, '')
  assert.match(run.stderr, /exactly one seat-rules marker/)
  const missing = inject(['session', 'claude'], { env: { CLAUDE_PLUGIN_ROOT: join(scratch, 'missing') } })
  assert.equal(missing.stdout, '')
  assert.match(missing.stderr, /cannot read the charter/)
  ok('a broken or missing charter exits 0 with empty stdout and a stderr diagnostic')
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

console.log(`\ncharter delivery: ALL PASS (${checks} checks)`)
