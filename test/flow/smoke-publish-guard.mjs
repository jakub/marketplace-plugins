#!/usr/bin/env node
// Smoke harness for both publish adapters over lib/hook-policy.mjs: publish-guard.mjs (Claude)
// and publish-guard-codex.mjs (Codex). Registry publication is the one rule they answer
// differently: Claude asks, Codex denies, because Codex runs a command whose hook answered
// `ask`. The merge tripwire is one decision, so every merge case runs through both.
// Run: node test/flow/smoke-publish-guard.mjs
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugins', 'flow')
const EXECUTOR = join(ROOT, 'scripts', 'land-merge.mjs')
const SHA = '0123456789abcdef0123456789abcdef01234567'

let bad = 0
const check = (name, ok, detail = '') => {
  if (!ok) bad++
  console.log(`  ${ok ? 'ok' : 'FAIL'}: ${name}${ok || !detail ? '' : ` → ${detail}`}`)
}

// Throwaway repositories, because "managed" is a property of the repository: the marker has to
// be committed at HEAD, not merely present in the working tree.
const tmp = mkdtempSync(join(tmpdir(), 'flow-publish-guard-'))
const env = {
  ...process.env, HOME: tmp,
  GIT_CONFIG_GLOBAL: join(tmp, 'none'), GIT_CONFIG_SYSTEM: join(tmp, 'none'),
  GIT_AUTHOR_NAME: 'flow smoke', GIT_AUTHOR_EMAIL: 'smoke@example.invalid',
  GIT_COMMITTER_NAME: 'flow smoke', GIT_COMMITTER_EMAIL: 'smoke@example.invalid',
}
const repo = (name, { marker = false, commit = true, dropMarker = false, untracked = false, origin = null } = {}) => {
  const dir = join(tmp, name)
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { env, stdio: 'ignore' })
  mkdirSync(join(dir, 'src'), { recursive: true })
  git('init', '-q', '-b', 'main')
  if (origin !== null) git('remote', 'add', 'origin', origin)
  if (marker || untracked) {
    mkdirSync(join(dir, '.flow'))
    writeFileSync(join(dir, '.flow', 'managed'), 'flow manages merges here\n')
  }
  if (marker) git('add', '.flow/managed')
  writeFileSync(join(dir, 'file.txt'), 'hello\n')
  git('add', 'file.txt')
  if (commit) git('commit', '-q', '-m', 'first')
  if (dropMarker) rmSync(join(dir, '.flow', 'managed'))
  return dir
}
const managed = repo('managed', { marker: true, origin: 'https://github.com/jakub/x.git' })
const plain = repo('plain', { origin: 'git@github.com:someone/x.git' })
const rootless = repo('rootless')
const dropped = repo('dropped', { marker: true, dropMarker: true }) // committed, then deleted: still managed
const untracked = repo('untracked', { untracked: true })           // never committed: not managed
const unborn = repo('unborn', { commit: false })                   // the probe cannot read HEAD: fails closed

const run = (script, command, { cwd = managed, raw, spawnCwd, path } = {}) => {
  const out = execFileSync(process.execPath, [join(ROOT, 'hooks', 'scripts', script)], {
    input: raw ?? JSON.stringify(cwd === null ? { tool_name: 'Bash', tool_input: { command } } : { tool_name: 'Bash', tool_input: { command }, cwd }),
    encoding: 'utf8', env: { ...env, ...(path ? { PATH: path } : {}) }, cwd: spawnCwd,
  }).trim()
  return out ? JSON.parse(out).hookSpecificOutput : null
}
const HOSTS = [['claude', 'publish-guard.mjs', 'ask'], ['codex', 'publish-guard-codex.mjs', 'deny']]
const answers = (want, command, name, options) => {
  for (const [host, script] of HOSTS) {
    const out = run(script, command, options)
    const got = out?.permissionDecision ?? 'pass'
    const expected = want === 'publish' ? HOSTS.find(([h]) => h === host)[2] : want
    check(`${name} (${host}) → ${expected}`, got === expected, `${got}: ${out?.permissionDecisionReason ?? ''}`)
  }
}
const deniesWith = (command, substring, name, options) => {
  for (const [host, script] of HOSTS) {
    const reason = run(script, command, options)?.permissionDecisionReason ?? ''
    check(`${name} (${host})`, reason.includes(substring), reason || 'allowed')
  }
}

console.log('registry publication: Claude asks, Codex denies')
for (const command of ['cargo publish', 'cargo publish -p example-core', 'npm publish --access public', 'pnpm publish',
  'yarn npm publish', 'twine upload dist/*', 'poetry publish', 'uv publish', 'gem push pkg/x.gem']) {
  answers('publish', command, command)
}
answers('publish', 'cargo publish --dry-run && cargo publish', 'a dry run exempts only its own segment')
answers('publish', 'cargo publish && echo --dry-run', 'a later dry-run token does not exempt a publish')
answers('publish', 'cargo publish --dry-run \\\\\ncargo publish', 'an escaped backslash is not a continuation')
answers('publish', 'npm publish --dry-run=false', 'a dry-run flag set false publishes')
answers('publish', '(cd $WT && cargo publish --dry-run) && cargo publish', 'a dry run that closes a subshell exempts only its own segment')
check('the Claude ask names the registry and why', run('publish-guard.mjs', 'cargo publish').permissionDecisionReason.includes('crates.io has no unpublish'))
const codexPublish = run('publish-guard-codex.mjs', 'cargo publish', { cwd: plain })?.permissionDecisionReason ?? ''
check('the Codex deny says it cannot ask', codexPublish.includes('cannot request confirmation'), codexPublish)
check('and hands publication to the human', codexPublish.includes('Registry publication stays manual'), codexPublish)

console.log('\nnot publication, on both hosts')
answers('pass', 'cargo publish --dry-run', 'a dry run is the safe rehearsal')
answers('pass', 'cargo publish --dry-run && echo done', 'a dry-run segment followed by ordinary work')
answers('pass', 'npm publish \\\n  --dry-run', 'a continuation is one command')
answers('pass', 'npm publish 2>&1 --dry-run', 'a fd redirect is not the & separator')
answers('pass', 'cargo build --release', 'an ordinary build')
answers('pass', 'docker push registry.internal.example/app:dev', 'a private registry push')
answers('pass', 'gh release create v1.2.3', 'a release deletes cleanly')
answers('pass', 'echo "remember to run cargo publish after the tag"', 'publishing named in a quoted string')
answers('pass', "gripe add <<'G'\nthe guard asked about cargo publish\nG", 'publishing named in a heredoc body')
answers('pass', `bash -c "git commit -m 'notes on npm publish'"`, 'publishing named in prose inside a shell string')
answers('pass', "cat <<'G' > release.sh\ncargo publish\nG", 'a heredoc written to a file, not to a shell')
answers('pass', "bash -lc 'cargo publish --dry-run'", 'a dry run inside a shell string')
answers('pass', 'env NOTE="cargo publish" ls', 'publishing named in a quoted env assignment')
answers('pass', 'bash -o errexit release.sh "cargo publish"', 'a quoted argument to a script a shell runs with options')
answers('pass', '(cd $WT && cargo publish --dry-run)', 'a dry run that closes a subshell, as the charter writes one')
answers('pass', '(cd $WT && npm publish --dry-run) 2>&1', 'a dry run that closes a subshell ahead of a redirect')
answers('pass', 'env -Scargo publish --dry-run', 'a dry run as the inline value of env -S')

console.log('\ntext a shell runs is a command, on both hosts')
for (const [name, command] of [
  ['a publish in a bash -lc string', "bash -lc 'cd pkg && npm publish'"],
  ['a publish in a sh -c string after options', 'sh -e -c "cargo publish"'],
  ['a publish handed to eval', 'eval "twine upload dist/*"'],
  ['a publish in a heredoc on a shell\'s stdin', "bash <<'S'\ncd pkg\ncargo publish\nS"],
  ['a publish two shells deep', `bash -c "sh -c 'gem push pkg/x.gem'"`],
  ['a publish in a bash -c string after a valued option', 'bash -o errexit -c "cargo publish"'],
  ['a publish in a bash -c string after a cluster ending in o', 'bash -euo pipefail -c "npm publish"'],
  ['a publish in a bash -c string after +o and -O', 'bash +o posix -O extglob -c "cargo publish"'],
  ['a publish handed to env -S', 'env -S "npm publish --access public"'],
  ['a publish handed to env --split-string=', 'env -i --split-string="cargo publish"'],
  ['a publish as the inline value of env -S', 'env -Scargo publish'],
  ['a publish as the inline value of env -iS', 'env -iSnpm publish --access public'],
  ['a publish as the inline value of env --split-string=', 'env -u X --split-string=cargo publish'],
]) answers('publish', command, name)

console.log('\nan uninspectable call: Codex fails closed, Claude fails open')
for (const [name, raw] of [['an unparseable body', '{'], ['a call with no command', '{}']]) {
  const out = run('publish-guard-codex.mjs', '', { raw })
  check(`${name} (codex) → deny`, out?.permissionDecision === 'deny' && /without an inspectable command/.test(out.permissionDecisionReason), JSON.stringify(out))
  check(`${name} (claude) → pass`, run('publish-guard.mjs', '', { raw }) === null)
}

console.log('\nin a repo with a committed .flow/managed, a merge is denied and routed to the executor')
const MERGE = `gh pr merge 12 --squash --match-head-commit ${SHA}`
deniesWith(MERGE, EXECUTOR, 'the denial names the executor by path')
deniesWith(MERGE, '<pr-number> <expected-head-sha>', 'and shows its two arguments')
deniesWith(MERGE, '.flow/managed', 'and says the repository opted in')
for (const [name, command] of [
  ['a bare merge', 'gh pr merge 12'],
  ['the -R form', 'gh -R jakub/x pr merge 12 --squash'],
  ['a path-qualified gh', '/usr/bin/gh pr merge 12'],
  ['the REST endpoint', 'gh api repos/jakub/x/pulls/12/merge -X PUT -f merge_method=squash'],
  ['a quoted REST path', 'gh api -X PUT "repos/jakub/x/pulls/12/merge"'],
  ['the REST endpoint with GET and a field', 'gh api -X GET repos/jakub/x/pulls/12/merge -f merge_method=squash'],
  ['the REST endpoint with PUT after a GET', 'gh api repos/jakub/x/pulls/12/merge -X GET -X PUT -f merge_method=squash'],
  ['the GraphQL mutation', `gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }'`],
  ['the GraphQL mutation on a heredoc', "gh api graphql -F query=@- <<'Q'\nmutation { mergePullRequest(input: {}) { clientMutationId } }\nQ"],
  ['a merge after the executor', `node ${EXECUTOR} 12 ${SHA} && gh pr merge 12`],
  ['a merge on a heredoc opener line', "cat <<'G' && gh pr merge 12\nbody\nG"],
  ['a merge in a bash -lc string', "bash -lc 'gh pr merge 12'"],
  ['a merge in a sh -c string after a cd', `cd /tmp && sh -c "gh pr merge 12 --squash"`],
  ['the REST endpoint in a shell string', `bash -c 'gh api -X PUT "repos/jakub/x/pulls/12/merge"'`],
  ['a merge in a heredoc on a shell\'s stdin', "bash -s <<'S'\ngh pr merge 12\nS"],
  ['a merge in a bash -c string after valued options', 'bash -euo pipefail -c "gh pr merge 12 --squash"'],
  ['a merge handed to env -S', 'env -S "gh pr merge 12"'],
  ['-R between pr and merge', 'gh pr -R jakub/x merge 12'],
  ['--repo between pr and merge', 'gh pr --repo jakub/x merge 12 --squash'],
  ['-R=<repo> between pr and merge', 'gh pr -R=jakub/x merge 12'],
  ['--repo=<repo> between pr and merge', 'gh pr --repo=jakub/x merge 12'],
  ['a quoted -R value between pr and merge', 'gh pr -R "jakub/x" merge 12 --squash'],
  ['-R before pr and --repo after it', 'gh -R jakub/x pr --repo jakub/x merge'],
  ['a merge in a subshell', '(gh pr merge 12)'],
  ['a bare merge in a subshell', '(gh pr merge)'],
  ['a merge after a cd in a subshell', '(cd /tmp && gh pr merge 12)'],
  ['a shell string in a subshell', '(bash -c "gh pr merge 12")'],
  ['env -S in a subshell', '(env -S "gh pr merge 12")'],
  ['eval in a subshell', '(eval "gh pr merge 12")'],
  ['a merge in a command substitution', 'out=$(gh pr merge 12 --squash)'],
  ['a merge behind a += assignment', 'FOO+=x gh pr merge 12'],
  ['-R<repo> between pr and merge', 'gh pr -Rjakub/x merge 12'],
  ['-R<repo> before pr', 'gh -Rjakub/x pr merge 12 --squash'],
  ['-R<repo> after merge', 'gh pr merge 12 -Rjakub/x'],
  ['a quoted -R<repo> between pr and merge', 'gh pr -R"jakub/x" merge 12'],
  ['-R<repo> twice between pr and merge', 'gh pr -Rjakub/x -Rjakub/x merge'],
  ['a merge as the inline value of env -S', 'env -Sgh pr merge 12'],
  ['a merge as the inline value of env --split-string=', 'env --split-string=gh pr merge 12 --squash'],
  ['a merge that closes a subshell after a cd', '(cd $WT && gh pr merge 12 -R jakub/x)'],
]) answers('deny', command, name)
deniesWith('gh pr -R jakub/x merge 12', EXECUTOR, 'a merge that names this checkout\'s own origin gets the managed denial')
deniesWith('(gh pr merge 12)', EXECUTOR, 'and so does a merge in a subshell')
deniesWith('gh pr -Rjakub/x merge 12', EXECUTOR, 'and one that names its origin in an attached -R value')
deniesWith('(cd $WT && gh pr merge 12 -R jakub/x)', EXECUTOR, 'and one whose -R value closes a subshell')
deniesWith('gh pr merge 12 --squash --body "see https://github.com/someone/else/pull/3"', EXECUTOR, 'and one whose --body holds another repository\'s pull request URL')
answers('deny', `cargo publish && ${MERGE}`, 'a publish beside a merge is denied, never asked')
answers('deny', MERGE, 'a subdirectory is still the repo', { cwd: join(managed, 'src') })
answers('deny', MERGE, 'a committed marker deleted from the worktree still counts', { cwd: dropped })
answers('deny', MERGE, 'a repo whose HEAD cannot be read fails closed', { cwd: unborn })
answers('deny', MERGE, 'a directory git cannot read fails closed', { cwd: join(tmp, 'nowhere') })
answers('deny', MERGE, 'with no cwd in the call, the hook reads its own directory', { cwd: null, spawnCwd: managed })
// A repository must not answer the managed question with its own executable named git. This
// one prints nothing, which would read as unmanaged, from a relative PATH entry ahead of the
// real git; the guard takes git from an absolute entry only, so the merge stays denied.
writeFileSync(join(managed, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
answers('deny', MERGE, 'a git planted in the repo behind a relative PATH entry does not answer', { spawnCwd: managed, path: `.:${env.PATH}` })
rmSync(join(managed, 'git'))
// git runs its helpers by PATH from inside the repository, so the git the guard runs must get a
// PATH of absolute entries only. This git, first on PATH, records a relative entry if it sees one
// and then answers as the real one does.
const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
const seen = join(tmp, 'guard-git-saw-relative')
const shimRan = join(tmp, 'guard-git-ran')
mkdirSync(join(tmp, 'abs-bin'))
writeFileSync(join(tmp, 'abs-bin', 'git'), `#!/bin/sh\n: > ${shimRan}\ncase ":$PATH:" in *:bin:*) : > ${seen};; esac\nexec ${realGit} "$@"\n`, { mode: 0o755 })
answers('deny', MERGE, 'the guard\'s git is handed a PATH of absolute entries only', { spawnCwd: managed, path: `${join(tmp, 'abs-bin')}:bin:${env.PATH}` })
// The deny alone would also follow from a guard that never ran this git and read the repo as managed.
check('the guard ran the git first on its PATH', existsSync(shimRan))
check('the guard\'s git saw no relative PATH entry', !existsSync(seen))

console.log('\nthe tripwire never matches the executor, and prose is not a merge')
for (const [name, command] of [
  ['the executor', `node ${EXECUTOR} 12 ${SHA}`],
  ['the executor from an installed cache', `node /home/x/.claude/plugins/cache/jakub/flow/0.42.0/scripts/land-merge.mjs 12 ${SHA}`],
  ['the executor by relative path', `node plugins/flow/scripts/land-merge.mjs 12 ${SHA}`],
  ['the executor under a path naming gh, api and merge', `node /srv/gh/api/merge/scripts/land-merge.mjs 12 ${SHA}`],
  ['the executor accepting a flake on a context with a colon', `node ${EXECUTOR} 12 ${SHA} --accept-flake 'ci/circleci: build:flaky_test'`],
  ['the executor accepting two flakes, both spellings', `node ${EXECUTOR} 12 ${SHA} --accept-flake e2e:test_login --accept-flake=unit:test_merge`],
  ['the executor on a rebased head, naming the reviewed one', `node ${EXECUTOR} 12 ${SHA} --reviewed ${'a'.repeat(40)} --accept-flake e2e:test_login`],
  ['the executor with --reviewed=<sha>', `node ${EXECUTOR} 12 ${SHA} --reviewed=${'a'.repeat(40)}`],
  ['a commit message about merging', 'git commit -m "chore: gh pr merge once CI is green"'],
  ['a comment quoting the command', 'gh pr comment 12 -b "run gh pr merge once green"'],
  ['a heredoc body naming it', "gripe add <<'G'\nthe guard denied gh pr merge 12\nG"],
  ['the executor in a shell string', `bash -lc 'node ${EXECUTOR} 12 ${SHA}'`],
  ['the executor in a shell string after valued options', `bash -euo pipefail -c 'node ${EXECUTOR} 12 ${SHA}'`],
  ['the executor handed to env -S', `env -S "node ${EXECUTOR} 12 ${SHA}"`],
  ['prose inside a shell string', `bash -c "git commit -m 'gh pr merge once green'"`],
  ['reading the pull request', 'gh pr view 12 --json state,mergeCommit'],
  ['a local merge', 'git merge --ff-only origin/main'],
  ['the executor in a subshell', `(node ${EXECUTOR} 12 ${SHA})`],
  ['the executor in a shell string in a subshell', `(bash -c "node ${EXECUTOR} 12 ${SHA}")`],
  ['the executor behind a += assignment', `FOO+=x node ${EXECUTOR} 12 ${SHA}`],
  ['a read with -R between pr and its verb', 'gh pr -R jakub/x view 12'],
  ['a list that searches for the word merge', 'gh pr --repo jakub/x list --search merge'],
  ['a read in a subshell', '(gh pr view 12 --json mergeable)'],
  ['a read with -R<repo> between pr and its verb', 'gh pr -Rjakub/x view 12'],
  ['a read of a branch named merge with -R<repo>', 'gh pr -Rjakub/x view merge'],
  ['the executor as the inline value of env -S', `env -Snode ${EXECUTOR} 12 ${SHA}`],
  ['a GET of the merge-status endpoint with -X', 'gh api -X GET repos/jakub/x/pulls/12/merge'],
  ['a GET of the merge-status endpoint with --method', 'gh api --method GET repos/jakub/x/pulls/12/merge'],
  ['a GET of the merge-status endpoint with --method=', 'gh api repos/jakub/x/pulls/12/merge --method=get'],
]) answers('pass', command, name)

console.log('\nin a repo without a committed marker, flow gates no merges')
answers('pass', MERGE, 'a plain merge', { cwd: plain })
answers('pass', 'gh api repos/someone/x/pulls/12/merge -X PUT', 'the REST endpoint', { cwd: plain })
answers('pass', MERGE, 'an untracked marker opts nothing in', { cwd: untracked })

console.log('\na merge that names a repository is judged only from that repository\'s checkout')
const ELSEWHERE = 'so it can only check a merge from there. Run the merge from a session in a checkout of the repository it names.'
for (const [name, command] of [
  ['-R after merge', 'gh pr merge 12 -R jakub/x'],
  ['-R between pr and merge', 'gh pr -R jakub/x merge 12 --squash'],
  ['-R before pr', 'gh -R jakub/x pr merge 12'],
  ['--repo=<repo>', 'gh pr merge --repo=jakub/x 12'],
  ['-R=<repo>', 'gh pr merge -R=jakub/x 12'],
  ['a quoted -R value', 'gh pr merge 12 -R "jakub/x"'],
  ['a -R value from a variable', 'gh pr merge 12 -R "$REPO"'],
  ['a host-qualified -R on another host', 'gh pr merge 12 -R github.example.com/someone/x'],
  ['a pull request URL', 'gh pr merge https://github.com/jakub/x/pull/12 --squash'],
  ['a quoted pull request URL', 'gh pr merge "https://github.com/jakub/x/pull/12"'],
  ['-R in a shell string', 'bash -c "gh pr merge 12 -R jakub/x"'],
  ['-R in a subshell', '(cd /tmp && gh pr merge 12 -R jakub/x)'],
  ['one target of two', 'gh pr merge 12 -R someone/x && gh pr merge 13 -R jakub/x'],
  ['-R<repo> after merge', 'gh pr merge 12 -Rjakub/x'],
  ['-R<repo> between pr and merge', 'gh pr -Rjakub/x merge 12 --squash'],
  ['-R<repo> before pr', 'gh -Rjakub/x pr merge 12'],
  ['a quoted -R<repo>', 'gh pr merge 12 -R"jakub/x"'],
  ['-R<repo> in a subshell after a cd', '(cd $WT && gh pr merge 12 -Rjakub/x)'],
  ['a pull request URL after a flag', 'gh pr merge --squash https://github.com/jakub/x/pull/12'],
  ['a pull request URL after options that take a value', `gh pr merge --match-head-commit ${SHA} -b "body" -t subject https://github.com/jakub/x/pull/12`],
  ['a pull request URL that closes a subshell', '(cd $WT && gh pr merge https://github.com/jakub/x/pull/12)'],
  ['a pull request URL as the inline value chain of env -S', 'env -Sgh pr merge https://github.com/jakub/x/pull/12'],
  ['a GH_REPO= prefix', 'GH_REPO=jakub/x gh pr merge 12'],
  ['a GH_REPO= prefix behind env', 'env GH_REPO=jakub/x gh pr merge 12 --squash'],
  ['a quoted GH_REPO= value', 'GH_REPO="jakub/x" gh pr merge 12'],
  ['a quoted GH_REPO= word behind env', 'env "GH_REPO=jakub/x" gh pr merge 12'],
  ['a GH_REPO= value from a variable', 'GH_REPO="$REPO" gh pr merge 12'],
  ['a GH_REPO= prefix among other assignments', 'GH_TOKEN=x GH_REPO=jakub/x GH_PAGER=cat gh pr merge 12'],
  ['a GH_REPO= prefix in a subshell after a cd', '(cd $WT && GH_REPO=jakub/x gh pr merge 12)'],
  ['a GH_REPO= prefix in a shell string', 'bash -c "GH_REPO=jakub/x gh pr merge 12"'],
  ['a GH_REPO= prefix ahead of a path-qualified gh', 'GH_REPO=jakub/x /usr/bin/gh pr merge 12'],
  ['a GH_REPO= prefix on another host', 'GH_REPO=github.example.com/someone/x gh pr merge 12'],
  ['a GH_REPO= prefix that disagrees with -R', 'GH_REPO=jakub/x gh pr merge 12 -R someone/x'],
]) {
  answers('deny', command, `${name}, from a plain checkout of another repository`, { cwd: plain })
  deniesWith(command, ELSEWHERE, `${name}: the denial says to merge from the target's checkout`, { cwd: plain })
}
deniesWith('gh pr merge 12 -R jakub/x', 'this merge names the repository "jakub/x", and this session\'s directory is a checkout of someone/x.', 'the denial names the target and this checkout\'s origin', { cwd: plain })
for (const command of [
  'gh pr merge 12 -Rjakub/x', 'gh -Rjakub/x pr merge 12', '(cd $WT && gh pr merge 12 -R jakub/x)', '(cd $WT && gh pr merge 12 -R "jakub/x")', '( (gh pr merge 12 --repo=jakub/x) )',
  'GH_REPO=jakub/x gh pr merge 12', 'env GH_REPO="jakub/x" gh pr merge 12', '(GH_REPO=jakub/x gh pr merge 12)',
]) {
  deniesWith(command, 'this merge names the repository "jakub/x", and this session\'s directory is a checkout of someone/x.', `the denial names the target as written, with no parenthesis: ${command}`, { cwd: plain })
}
for (const command of ['gh pr merge 12 -R someone/else', 'GH_REPO=someone/else gh pr merge 12']) {
  deniesWith(command, ELSEWHERE, `a managed checkout does not vouch for another repository either: ${command}`, { cwd: managed })
  for (const [host, script] of HOSTS) {
    const reason = run(script, command, { cwd: managed })?.permissionDecisionReason ?? ''
    check(`and that denial is not the managed one (${host}): ${command}`, reason !== '' && !reason.includes(EXECUTOR), reason)
  }
}
for (const cwd of [rootless, join(tmp, 'nowhere')]) {
  deniesWith('gh pr merge 12 -R jakub/x', 'this session\'s directory has no origin remote that reads as a repository', `a directory with no origin vouches for no target (${cwd.slice(tmp.length + 1)})`, { cwd })
}
for (const [name, command] of [
  ['its own origin', 'gh pr merge 12 -R someone/x'],
  ['its own origin in another case', 'gh pr -R Someone/X merge 12'],
  ['its own origin with the host', 'gh pr merge 12 --repo github.com/someone/x'],
  ['its own origin as a pull request URL', 'gh pr merge https://github.com/someone/x/pull/12 --squash'],
  ['no repository', 'gh pr merge 12 --squash'],
  ['another repository on a read', 'gh pr view 12 -R jakub/x'],
  ['its own origin attached to -R', 'gh pr merge 12 -Rsomeone/x'],
  ['its own origin attached to -R between pr and merge', 'gh pr -RSomeone/X merge 12'],
  ['its own origin in a -R value that closes a subshell', '(cd $WT && gh pr merge 12 -R someone/x)'],
  ['its own origin in a quoted -R value that closes two subshells', '( (gh pr merge 12 -R "someone/x") )'],
  ['its own origin as a pull request URL that closes a subshell', '(cd $WT && gh pr merge https://github.com/someone/x/pull/12)'],
  ['another repository\'s pull request URL in --body', 'gh pr merge 12 --squash --body "see https://github.com/jakub/x/pull/3"'],
  ['another repository\'s pull request URL in -b and -t', 'gh pr merge 12 -t "Merge https://github.com/jakub/x/pull/3" -b "closes https://github.com/jakub/x/pull/4"'],
  ['another repository\'s pull request URL in --subject, unquoted', 'gh pr merge --subject https://github.com/jakub/x/pull/3 12'],
  ['another repository\'s pull request URL in --body=', 'gh pr merge 12 --body="https://github.com/jakub/x/pull/3"'],
  ['another repository\'s pull request URL in --body-file, -F and --author-email', 'gh pr merge 12 --body-file https://github.com/jakub/x/pull/3 -F https://github.com/jakub/x/pull/4 --author-email https://github.com/jakub/x/pull/5'],
  ['another repository\'s pull request URL behind --match-head-commit', `gh pr merge --match-head-commit https://github.com/jakub/x/pull/3 12`],
  ['its own pull request URL and another\'s in the body', 'gh pr merge https://github.com/someone/x/pull/12 --body "reverts https://github.com/jakub/x/pull/3"'],
  ['its own origin as a GH_REPO= prefix', 'GH_REPO=someone/x gh pr merge 12'],
  ['its own origin as a GH_REPO= prefix behind env, in another case', 'env GH_REPO=Someone/X gh pr merge 12 --squash'],
  ['its own origin as a quoted GH_REPO= prefix with the host', 'GH_REPO="github.com/someone/x" gh pr merge 12'],
  ['another repository as a GH_REPO= prefix on a read', 'GH_REPO=jakub/x gh pr view 12'],
  ['another repository\'s GH_REPO= in --body', 'gh pr merge 12 --body "GH_REPO=jakub/x"'],
  ['another repository\'s GH_REPO= as the value of -t', 'gh pr merge 12 -t GH_REPO=jakub/x'],
  ['another repository\'s GH_REPO= on the command before the merge', 'GH_REPO=jakub/x gh pr view 12 && gh pr merge 12'],
  ['another prefix whose name ends in GH_REPO', 'MY_GH_REPO=jakub/x gh pr merge 12'],
  ['an empty GH_REPO= prefix', 'GH_REPO= gh pr merge 12'],
]) answers('pass', command, `a plain checkout merging with ${name}`, { cwd: plain })
answers('pass', MERGE, 'a plain checkout with no origin and a merge that names no repository', { cwd: rootless })
answers('deny', 'gh pr merge 12 -R JAKUB/x', 'a managed checkout named in another case is still managed')
deniesWith('gh pr merge 12 -R JAKUB/x', EXECUTOR, 'and gets the managed denial')
deniesWith('GH_REPO=jakub/x gh pr merge 12', EXECUTOR, 'and so does a merge that names the managed checkout in a GH_REPO= prefix')
answers('pass', `GH_REPO=someone/else node ${EXECUTOR} 12 ${SHA}`, 'the executor behind a GH_REPO= prefix is still no merge command')

rmSync(tmp, { recursive: true, force: true })
console.log(bad === 0 ? '\npublish-guard: ALL PASS' : `\npublish-guard: ${bad} FAILURE(S)`)
process.exit(bad === 0 ? 0 : 1)
