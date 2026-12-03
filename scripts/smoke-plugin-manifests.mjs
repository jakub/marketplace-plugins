#!/usr/bin/env node
// Validate the Claude, Codex and Antigravity plugin manifests, every registered Claude and Codex
// hook command path, and plugin hygiene (no test or fixture files and no blob over 512 KB under
// plugins/). Versions and descriptions are derived from the marketplace manifest, not pinned
// here: the invariant is that a plugin's Claude manifest, its Codex and Antigravity manifests
// when it has them, and its marketplace entry all agree. The version is what a plugin manager
// names a cache directory after; the description is what a human reads in a listing, and it
// forked once unwatched. A release is those edits, which scripts/bump-version.mjs makes together,
// and nothing else - the marketplace manifest carries no catalog version, because no software
// reads one.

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
