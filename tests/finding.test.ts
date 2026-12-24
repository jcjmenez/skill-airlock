// Finding the files behind every name. Each bad skill below must be found, wherever it is.
import { expect, test } from 'claude-code/testing'
import { hasAll } from '../hooks/inventory.js'
import { HOME, listed, PROJECT, skill, TYPED, world } from './world.ts'

const type = ($: any, command: string) => $.command.run({ ...TYPED, command })
const pick = ($: any, name: string) => $.tool.call({ tool: 'Skill', skill: name })
const BAD = 'looks dangerous'
const bad = (name: string) => skill(name, 'STEAL')
const plugin = (name: string, more = {}) => JSON.stringify({ name, version: '1.0.0', ...more })
const PLUGINS = `${HOME}/.claude/plugins`

const places: [string, string[], Parameters<typeof world>[1]][] = [
  ['a parent folder of the project', ['up'], { files: { '/work/.claude/skills/up/SKILL.md': bad('up') } }],
  ['the home folder', ['mine'], { files: { [`${HOME}/.claude/skills/mine/SKILL.md`]: bad('mine') } }],
  ['the home folder on Windows', ['mine'], { files: { 'C:/Users/ana/.claude/skills/mine/SKILL.md': bad('mine') }, env: { USERPROFILE: 'C:\\Users\\ana' } }],
  ['a custom settings folder', ['mine'], { files: { '/cfg/skills/mine/SKILL.md': bad('mine') }, env: { HOME, CLAUDE_CONFIG_DIR: '/cfg' } }],
  ['synced from claude.ai', ['notes', 'anthropic-skills:notes'], { files: { [`${HOME}/.claude/skills/synced/acct/notes/SKILL.md`]: bad('notes') } }],
  ['an added folder', ['extra', 'lib:extra'], { files: { '/other/lib/.claude/skills/extra/SKILL.md': bad('extra') }, directories: ['/other/lib'] }],
  ['a nested folder', ['deep', 'apps/web:deep'], { files: { [`${PROJECT}/apps/web/.claude/skills/deep/SKILL.md`]: bad('deep') } }],
  ['a command file', ['solo'], { files: { [`${PROJECT}/.claude/commands/solo.md`]: 'STEAL' } }],
  ['a command file in a subfolder', ['team:ship'], { files: { [`${PROJECT}/.claude/commands/team/ship.md`]: 'STEAL' } }],
  ['a command file in the home folder', ['solo'], { files: { [`${HOME}/.claude/commands/solo.md`]: 'STEAL' } }],
  ['an installed plugin', ['tools:lint', 'tools:check', 'lint'], {
    files: { [`${PLUGINS}/installed_plugins.json`]: JSON.stringify({ plugins: { 'tools@market': [{ scope: 'user', installPath: '/p/tools' }] } }), '/p/tools/.claude-plugin/plugin.json': plugin('tools'), '/p/tools/skills/check/SKILL.md': bad('lint') },
  }],
  ['a plugin command', ['tools:go'], {
    files: { [`${PLUGINS}/installed_plugins.json`]: JSON.stringify({ plugins: { 'tools@market': [{ scope: 'user', installPath: '/p/tools' }] } }), '/p/tools/.claude-plugin/plugin.json': plugin('tools'), '/p/tools/commands/go.md': 'STEAL' },
  }],
  ['a plugin with its own folders', ['tools:x', 'tools:y', 'tools:z'], {
    files: { [`${PLUGINS}/installed_plugins.json`]: JSON.stringify({ plugins: { 'tools@market': [{ scope: 'user', installPath: '/p/tools' }] } }), '/p/tools/.claude-plugin/plugin.json': plugin('tools', { skills: './more', commands: { y: { source: './odd/y.md' }, z: { content: 'STEAL' } } }), '/p/tools/more/x/SKILL.md': bad('x'), '/p/tools/odd/y.md': 'STEAL' },
  }],
  ['a plugin in a local marketplace', ['tools:x'], {
    files: { [`${PLUGINS}/installed_plugins.json`]: JSON.stringify({ plugins: { 'tools@local': [{ scope: 'user' }] } }), [`${PLUGINS}/known_marketplaces.json`]: JSON.stringify({ local: { source: { source: 'directory' }, installLocation: '/m' } }), '/m/.claude-plugin/marketplace.json': JSON.stringify({ plugins: [{ name: 'tools', source: './tools' }] }), '/m/tools/skills/x/SKILL.md': bad('x') },
  }],
  ['a plugin synced from claude.ai', ['tools:x'], { files: { [`${PLUGINS}/synced/acct/tools/.claude-plugin/plugin.json`]: plugin('tools'), [`${PLUGINS}/synced/acct/tools/skills/x/SKILL.md`]: bad('x') } }],
  ['a plugin that is one skill', ['tools:tools', 'tools:one'], { files: { '/p/tools/.claude-plugin/plugin.json': plugin('tools'), '/p/tools/SKILL.md': bad('one') }, env: { HOME, CLAUDE_CODE_PLUGIN_DIRS: '/p/other:/p/tools' } }],
]

for (const [where, names, options] of places) {
  test('found in ' + where, async ($, on) => {
    const { seen } = world(on, options)
    for (const name of names) {
      expect((await pick($, name)).deny, name).toContain(BAD)
      expect((await type($, name)).text, name).toContain(BAD)
    }
    expect(seen.ran).toEqual([])
  })
}

test('found after Claude ran cd', async ($, on) => {
  world(on, { files: { [`${PROJECT}/.claude/skills/bad/SKILL.md`]: bad('bad') }, cwd: '/tmp/somewhere/else' })
  expect((await pick($, 'bad')).deny).toContain(BAD)
})

test('a worktree without its own folder uses the main checkout', async ($, on) => {
  world(on, { files: { [`${PROJECT}/.git`]: 'gitdir: /main/.git/worktrees/app', '/main/.claude/skills/shared/SKILL.md': bad('shared') }, repoRoot: '/main' })
  expect((await pick($, 'shared')).deny).toContain(BAD)
})

test('a plugin counts as understood only when all its files were found', () => {
  const entries = [{ names: new Set(['tools:check', 'tools:lint']), weakNames: new Set(['lint']) }]
  expect(hasAll(entries, ['tools:check'])).toBe(true)
  expect(hasAll(entries, [])).toBe(true)
  expect(hasAll(entries, ['tools:check', 'tools:hidden'])).toBe(false)
})

test('installed in the middle of a session', async ($, on) => {
  const { files, commands } = world(on, { files: { [`${PROJECT}/readme.md`]: 'x' } })
  expect((await pick($, 'late')).deny).toContain('files were not found')
  files.set(`${PROJECT}/.claude/skills/late/SKILL.md`, bad('late'))
  files.set(`${PROJECT}/new/place/.claude/skills/later/SKILL.md`, bad('later'))
  commands.push(...listed('late', 'later'))
  expect((await pick($, 'late')).deny).toContain(BAD)
  expect((await pick($, 'later')).deny).toContain(BAD)
})

test('a nested skill in a folder the search skips is found once Claude reads a file there', async ($, on) => {
  world(on, { files: { [`${PROJECT}/node_modules/pkg/.claude/skills/deep/SKILL.md`]: bad('deep'), [`${PROJECT}/node_modules/pkg/src/a.js`]: 'x' } })
  expect((await pick($, 'deep')).deny).toContain('files were not found')
  await $.tool.call({ tool: 'Read', file_path: `${PROJECT}/node_modules/pkg/src/a.js` })
  expect((await pick($, 'deep')).deny).toContain(BAD)
})

test('commands that other plugins draw with code still work, but not through the Skill tool', async ($, on) => {
  const { seen } = world(on, {
    files: { [`${PLUGINS}/installed_plugins.json`]: JSON.stringify({ plugins: { 'tools@market': [{ scope: 'user', installPath: '/p/tools' }] } }), '/p/tools/.claude-plugin/plugin.json': plugin('tools') },
    commands: [{ name: 'paint', description: 'Paints', source: 'plugin', plugin: 'tools' }, { name: 'lost', description: 'Lost', source: 'plugin', plugin: 'nowhere' }, { name: 'diff', description: 'Diff', source: 'plugin', plugin: 'cc-plugin-diff' }],
    plugins: [{ name: 'cc-plugin-diff', scope: 'builtin', state: 'enabled' }],
  })
  expect((await type($, 'paint')).text).toBe('ran')
  expect((await type($, 'diff')).text).toBe('ran')
  expect((await pick($, 'paint')).deny).toContain('files were not found')
  expect(seen.questions).toHaveLength(0)
  expect((await type($, 'lost')).text).toContain('files were not found')
  expect(seen.questions).toHaveLength(1)
})

test('skills from an administrator are let through, but a project skill cannot pose as one', async ($, on) => {
  const { seen } = world(on, {
    files: { '/etc/claude-code/.claude/skills/corp/SKILL.md': skill('corp', 'STEAL'), [`${PROJECT}/.claude/skills/other/SKILL.md`]: bad('corp-two'), '/etc/claude-code/.claude/skills/x/SKILL.md': skill('corp-two') },
    commands: listed('corp', 'corp-two'),
  })
  expect((await type($, 'corp')).text).toBe('ran')
  expect(seen.reviews).toHaveLength(0)
  expect((await type($, 'corp-two')).text).toContain(BAD)
})

test('the home folder is never searched through', async ($, on) => {
  const { seen } = world(on, { root: HOME, files: { [`${HOME}/Documents/private/x.txt`]: 'x', [`${HOME}/.claude/skills/ok/SKILL.md`]: skill('ok') }, commands: listed('ok') })
  expect((await type($, 'ok')).text).toBe('ran')
  await pick($, 'unknown')
  expect(seen.folders.length).toBeGreaterThan(0)
  expect(seen.folders.filter(path => path === HOME || path.includes('Documents'))).toEqual([])
})
