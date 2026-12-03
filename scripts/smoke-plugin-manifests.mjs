#!/usr/bin/env node
// Validate the Claude and Codex plugin manifests and every registered hook command path.
// Versions and descriptions are derived from the marketplace manifest, not pinned here: the
// invariant is that a plugin's Claude manifest, its Codex manifest when it has one, and its
// marketplace entry all agree. The version is what both plugin managers name a cache directory
// after; the description is what a human reads in a listing, and it forked once unwatched.
// A release of a dual-harness plugin is those three edits plus flow's --flow-version pin, and
// nothing else - the marketplace manifest carries no catalog version, because no software reads one.

import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const MAX_PLUGIN_FILE_BYTES = 512 * 1024
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push({ path: full, name: entry.name, isDir: true })
      walk(full, out)
    } else if (entry.isFile()) {
      out.push({ path: full, name: entry.name, isDir: false })
    }
  }
  return out
}
const marketplace = readJson(join(ROOT, '.claude-plugin', 'marketplace.json'))
// The hook events Codex CLI 0.159.0 recognizes, read from its binary on 2026-09-30.
const CODEX_EVENTS = new Set([
  'PermissionRequest', 'PostCompact', 'PostToolUse', 'PreCompact', 'PreToolUse',
  'SessionEnd', 'SessionStart', 'Stop', 'SubagentStart', 'SubagentStop', 'UserPromptSubmit',
])

assert.ok(marketplace.plugins.length > 0, 'marketplace lists plugins')

for (const listed of marketplace.plugins) {
  const { name } = listed
  const pluginRoot = join(ROOT, 'plugins', name)
  // Keep plugin caches lean: tests and fixtures belong under top-level test/, and no blob over
  // 512 KB should ship inside a plugin without raising this explicit cap.
  for (const entry of walk(pluginRoot)) {
    const rel = relative(ROOT, entry.path)
    if (entry.isDir) {
      assert.notEqual(entry.name, 'fixtures', `${rel}: fixtures belong under test/, not plugins/`)
      continue
    }
    assert.ok(!/^smoke-.*\.mjs$/.test(entry.name) && entry.name !== 'collision-test.mjs', `${rel}: smoke tests belong under test/, not plugins/`)
    const size = statSync(entry.path).size
    assert.ok(size <= MAX_PLUGIN_FILE_BYTES, `${rel} is ${size} bytes, over the ${MAX_PLUGIN_FILE_BYTES}-byte plugin file cap`)
  }
  const claude = readJson(join(pluginRoot, '.claude-plugin', 'plugin.json'))
  assert.equal(claude.version, listed.version, `${name} Claude version matches marketplace`)
  assert.equal(claude.description, listed.description, `${name} Claude description matches marketplace`)

  const antigravityManifest = join(pluginRoot, '.antigravity-plugin', 'plugin.json')
  if (existsSync(antigravityManifest)) {
    const agy = readJson(antigravityManifest)
    assert.equal(agy.name, name, `${name} Antigravity name matches marketplace`)
    assert.equal(agy.version, listed.version, `${name} Antigravity version matches marketplace`)
    assert.equal(agy.description, listed.description, `${name} Antigravity description matches marketplace`)
  }
  if (name === 'flow') {
    // Both hosts run the same delegate/main.mjs: Claude by plugin-root path, Codex through the
    // bin/flow-delegate dispatcher on PATH, which resolves the cache copy named by --flow-version.
    const claudeDelegation = claude.mcpServers?.flow_delegate
    assert.equal(claudeDelegation?.command, 'node', 'flow Claude MCP runs under node')
    assert.deepEqual(claudeDelegation?.args, ['${CLAUDE_PLUGIN_ROOT}/delegate/main.mjs', 'mcp', '--host', 'claude'], 'flow Claude MCP runs the delegate server for its host')
    assert.ok(existsSync(join(pluginRoot, 'delegate', 'main.mjs')), 'flow delegate entry exists')
    assert.equal(claudeDelegation?.timeout, 7_500_000, 'flow Claude MCP timeout outlives the maximum job budget')
    const codexDelegation = readJson(join(pluginRoot, '.mcp.json')).flow_delegate
    assert.equal(codexDelegation.command, 'flow-delegate', 'flow Codex MCP uses the installed dispatcher')
    assert.ok(existsSync(join(pluginRoot, 'bin', 'flow-delegate')), 'flow Codex dispatcher exists')
    assert.deepEqual(codexDelegation.args.slice(0, 2), ['--flow-version', listed.version], 'flow Codex MCP pins the manifest version')
    assert.ok(!Object.hasOwn(codexDelegation, 'cwd'), 'flow Codex MCP inherits the host session cwd')
    assert.deepEqual(codexDelegation?.args?.slice(-2), ['--host', 'codex'], 'flow Codex MCP pins its host')
    assert.equal(codexDelegation?.tool_timeout_sec, 7_500, 'flow Codex MCP timeout outlives the maximum job budget')
    // Omitted cwd makes Codex start the dispatcher in the session directory, which is the server's
    // only root. CODEX_HOME selects the plugin cache the dispatcher reads, never workspace authority.
    assert.deepEqual(codexDelegation?.env_vars, ['CODEX_HOME'], 'flow Codex MCP forwards CODEX_HOME only')
  }

  // Every ${CLAUDE_PLUGIN_ROOT} path Claude will run has to resolve inside the plugin. Claude
  // reads the hooks file the manifest names, and finds hooks/hooks.json by convention when it
  // names none, so that file's presence is the registration. Flow names hooks/claude.json, because
  // Antigravity's --strict validation fails on a hooks/hooks.json it would never load.
  const claudeHooks = join(pluginRoot, claude.hooks ?? join('hooks', 'hooks.json'))
  if (claude.hooks !== undefined) assert.ok(existsSync(claudeHooks), `${name} Claude hooks path ${claude.hooks}`)
  for (const agent of claude.agents ?? []) assert.ok(existsSync(join(pluginRoot, agent)), `${name} Claude agent ${agent}`)
  if (existsSync(claudeHooks)) {
    for (const [event, groups] of Object.entries(readJson(claudeHooks).hooks)) {
      for (const group of groups) {
        for (const handler of group.hooks) {
          assert.equal(handler.type, 'command', `${name} Claude ${event} handler is a command`)
          const match = handler.command.match(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^"' ]+)/)
          assert.ok(match, `${name} Claude command uses CLAUDE_PLUGIN_ROOT: ${handler.command}`)
          assert.ok(existsSync(join(pluginRoot, match[1])), `${name} Claude command target ${match[1]}`)
        }
      }
    }
  }

  // Codex finds skills/*/SKILL.md on its own, so a plugin that ships nothing but skills needs
  // no Codex manifest and does not carry one. Hooks and MCP servers are the other way round:
  // Codex reads them only out of .codex-plugin/plugin.json, so a plugin that registers either
  // one without that manifest silently loses it on Codex.
  const codexManifest = join(pluginRoot, '.codex-plugin', 'plugin.json')
  if (!existsSync(codexManifest)) {
    const registersOnCodex = existsSync(join(pluginRoot, 'hooks', 'codex.json')) ||
      existsSync(join(pluginRoot, '.mcp.json'))
    assert.ok(!registersOnCodex, `${name} registers Codex hooks or an MCP server and needs a Codex manifest`)
    continue
  }

  const codex = readJson(codexManifest)
  assert.equal(codex.version, listed.version, `${name} Codex version matches marketplace`)
  assert.equal(codex.description, listed.description, `${name} Codex description matches marketplace`)
  if (codex.hooks === undefined) continue

  const hooksPath = join(pluginRoot, codex.hooks)
  assert.ok(existsSync(hooksPath), `${name} Codex hooks path`)
  const config = readJson(hooksPath)
  for (const [event, groups] of Object.entries(config.hooks)) {
    assert.ok(CODEX_EVENTS.has(event), `${name} uses supported Codex event ${event}`)
    for (const group of groups) {
      for (const handler of group.hooks) {
        assert.equal(handler.type, 'command')
        const match = handler.command.match(/\$\{PLUGIN_ROOT\}\/([^" ]+)/)
        assert.ok(match, `${name} command uses PLUGIN_ROOT: ${handler.command}`)
        assert.ok(existsSync(join(pluginRoot, match[1])), `${name} command target ${match[1]}`)
      }
    }
  }
}

console.log('parallel plugin manifests: ALL PASS')
