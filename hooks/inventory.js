// Finds the files behind every skill and command name. When unsure whether a name could mean a folder,
// it lists the folder: checking one too many is safe, missing one is not.
import { parseHeader } from '../core/header.js'
import { slash } from './files.js'

const WALK_LIMIT = 3000
const SKIP_IN_WALK = /^(?:\..*|node_modules)$/

// What this session has seen so far. A reload starts these over, and the next stock fills them again.
const roots = new Set()
const touched = new Set()
const nestedBases = new Set()
const walks = new Map()
const pluginRoots = new Map()

const fold = name => name.normalize('NFC').toLowerCase()
const parent = path => path.slice(0, Math.max(path.lastIndexOf('/'), 0)) || '/'
const last = path => path.slice(path.lastIndexOf('/') + 1)
const isInside = (path, root) => path === root || path.startsWith(root === '/' ? '/' : root + '/')

export function heardPlugin(name, root, provides) {
  if (root && root !== 'builtin') pluginRoots.set(slash(root), { name, files: [...(provides?.skills ?? []), ...(provides?.commands ?? [])] })
}

// Claude Code says which skills and commands of a plugin come from files. If we miss one, we do not understand its folders.
export function hasAll(entries, names) {
  return names.every(name => entries.some(e => e.names.has(fold(name)) || e.weakNames.has(fold(name))))
}

// Claude reading or editing a file makes the skills of its folder, and of the folders above it, available.
export function heardFile(path) {
  if (typeof path === 'string' && /^(?:\/|[A-Za-z]:[\\/])/.test(path)) touched.add(parent(slash(path)))
}

async function exists($, path) {
  return $.fs.exists(path).catch(() => false)
}

async function list($, path) {
  return (await exists($, path)) ? $.fs.list(path).catch(() => []) : []
}

async function readJson($, path) {
  try { return JSON.parse(await $.fs.read(path)) } catch { return null }
}

// The whole file, because a header can be long. One that cannot be read may hide anything, so it is a problem.
async function readHeader($, file) {
  const text = await $.fs.read(file).catch(() => null)
  return text === null ? { ...parseHeader('---\nskills:'), problem: 'its file cannot be read' } : parseHeader(text)
}

// names always lead here. weakNames lead here only when nothing else has that name.
function entry(where, file, dir, header, names, weakNames = []) {
  return {
    where, file, dir, header, names: new Set(names.filter(Boolean).map(fold)), weakNames: new Set(weakNames.filter(Boolean).map(fold)),
    folder: fold(dir ? last(dir) : last(file).replace(/\.md$/i, '')), key: file,
  }
}

async function skillsIn($, base, where, prefixes = []) {
  const items = (await list($, base)).filter(item => !item.name.startsWith('.') && item.kind !== 'file' && !(where === 'personal' && item.name.toLowerCase() === 'synced'))
  const found = await Promise.all(items.map(async item => {
    const dir = base + '/' + item.name, file = dir + '/SKILL.md'
    if (!(await exists($, file))) return null
    const header = await readHeader($, file), own = [item.name, header.name].filter(Boolean)
    const prefixed = prefixes.flatMap(prefix => own.map(name => prefix + ':' + name))
    return where === 'synced' ? entry(where, file, dir, header, prefixed, own) : entry(where, file, dir, header, [...own, ...prefixed])
  }))
  return found.filter(Boolean)
}

async function markdownIn($, base, prefix = '', depth = 0) {
  if (depth > 10) return []
  const found = await Promise.all((await list($, base)).map(async item => {
    const path = base + '/' + item.name
    if (/\.md$/i.test(item.name)) return [{ file: path, name: prefix + item.name.slice(0, -3) }]
    if (item.kind === 'file' || item.name.startsWith('.')) return []
    if (item.isLink && (await $.fs.stat(path).catch(() => null))?.kind !== 'dir') return []
    return markdownIn($, path, prefix + item.name + ':', depth + 1)
  }))
  return found.flat()
}

async function commandsIn($, base, where, prefixes = []) {
  return Promise.all((await markdownIn($, base)).map(async ({ file, name }) =>
    entry(where, file, null, await readHeader($, file), [name, ...prefixes.map(prefix => prefix + ':' + name)])))
}

const asList = value => (Array.isArray(value) ? value : value ? [value] : []).filter(item => typeof item === 'string')

// A plugin's skills and commands, by the plugin's own name and by the name it was installed under.
async function pluginParts($, root, installedAs, extra) {
  const manifest = (await readJson($, root + '/.claude-plugin/plugin.json')) ?? {}
  const names = [...new Set([manifest.name, ...installedAs].filter(name => typeof name === 'string' && name))]
  const at = path => slash(root + '/' + path.replace(/^\.\/?/, ''))
  const under = name => names.flatMap(plugin => [name.startsWith(plugin + ':') ? name : plugin + ':' + name])
  const entries = []

  const addSkill = async (dir, isRoot) => {
    const file = dir + '/SKILL.md'
    if (!(await exists($, file))) return false
    const header = await readHeader($, file), own = [last(dir), header.name].filter(Boolean)
    entries.push({ ...entry('plugin', file, dir, header, own.flatMap(under), own), isPluginRoot: isRoot })
    return true
  }
  const skillPaths = new Set([root + '/skills', ...asList(manifest.skills).map(at), ...asList(extra.skills).map(at)])
  await addSkill(root, true)
  for (const base of skillPaths) {
    if (base === root || (await addSkill(base, false))) continue
    for (const item of await list($, base)) if (item.kind !== 'file' && !item.name.startsWith('.')) await addSkill(base + '/' + item.name, false)
  }

  const addCommand = async (file, name) => entries.push(entry('plugin', file, null, await readHeader($, file), under(name), [name]))
  const commandPaths = [root + '/commands']
  for (const declared of [manifest.commands, extra.commands]) {
    if (declared && typeof declared === 'object' && !Array.isArray(declared)) {
      for (const [name, command] of Object.entries(declared)) {
        if (typeof command?.source === 'string' && (await exists($, at(command.source)))) await addCommand(at(command.source), name)
        else if (typeof command?.content === 'string') {
          entries.push({ ...entry('plugin', `${root}/.claude-plugin/plugin.json#${name}`, null, parseHeader(command.content), under(name), [name]), text: command.content })
        }
      }
    } else commandPaths.push(...asList(declared).map(at))
  }
  for (const path of new Set(commandPaths)) {
    if (/\.md$/i.test(path)) { if (await exists($, path)) await addCommand(path, last(path).slice(0, -3)) }
    else for (const { file, name } of await markdownIn($, path)) await addCommand(file, name)
  }

  const agentFiles = [...asList(manifest.agents), ...asList(extra.agents)].map(at).filter(path => /\.md$/i.test(path))
  return { names, entries, agents: { base: root + '/agents', files: agentFiles, plugins: names } }
}

// Every plugin folder this machine knows about: Map(root -> { names, extra }).
async function findPlugins($, home, pluginsHome, syncedHome, skillFolders) {
  const found = new Map()
  const add = (root, name, extra = {}) => {
    const known = found.get(slash(root)) ?? { names: new Set(), extra: {} }
    if (name) known.names.add(name)
    found.set(slash(root), { names: known.names, extra: { ...known.extra, ...extra } })
  }
  for (const [root, { name }] of pluginRoots) add(root, name)
  for (const root of skillFolders) if (await exists($, root + '/.claude-plugin/plugin.json')) add(root)
  const listedDirs = (await $.env.get('CLAUDE_CODE_PLUGIN_DIRS')) ?? ''
  for (const path of listedDirs.split(/^[A-Za-z]:/.test(home) ? ';' : ':')) if (path) add(path.replace(/^~(?=[\\/]|$)/, home))

  const installed = ((await readJson($, pluginsHome + '/installed_plugins.json')) ?? {}).plugins ?? {}
  const markets = (await readJson($, pluginsHome + '/known_marketplaces.json')) ?? {}
  for (const [id, records] of Object.entries(installed)) {
    const at = id.lastIndexOf('@'), name = id.slice(0, at), market = markets[id.slice(at + 1)]
    for (const record of Array.isArray(records) ? records : [records]) if (typeof record?.installPath === 'string') add(record.installPath, name)
    if (typeof market?.installLocation !== 'string') continue
    // The marketplace can add folders of its own to a plugin, and a local one loads its plugins in place.
    const base = slash(market.installLocation), listed = (await readJson($, base + '/.claude-plugin/marketplace.json'))?.plugins
    const item = Array.isArray(listed) ? listed.find(plugin => plugin?.name === name) : null
    if (!item) continue
    const extra = { skills: item.skills, commands: item.commands, agents: item.agents }
    for (const record of Array.isArray(records) ? records : [records]) if (typeof record?.installPath === 'string') add(record.installPath, name, extra)
    if (typeof item.source === 'string') add(base + '/' + item.source.replace(/^\.\/?/, ''), name, extra)
  }
  for (const account of await list($, syncedHome)) {
    if (account.kind === 'file' || account.name.startsWith('.')) continue
    for (const plugin of await list($, `${syncedHome}/${account.name}`)) {
      if (plugin.kind === 'file' || plugin.name.startsWith('.')) continue
      const root = `${syncedHome}/${account.name}/${plugin.name}`
      if (await exists($, root + '/.claude-plugin')) add(root, plugin.name)
      else for (const version of await list($, root)) if (version.kind !== 'file' && !version.name.startsWith('.')) add(root + '/' + version.name, plugin.name)
    }
  }
  return found
}

// Looks for .claude/skills below the project folder. Folders Claude has touched are looked at anyway,
// so stopping at the limit in a huge repository is fine.
async function walkForNested($, root) {
  let level = [root], count = 0
  while (level.length && count < WALK_LIMIT) {
    const next = []
    for (let i = 0; i < level.length && count < WALK_LIMIT; i += 16) {
      const batch = level.slice(i, i + 16)
      count += batch.length
      for (const [j, items] of (await Promise.all(batch.map(dir => $.fs.list(dir).catch(() => [])))).entries()) {
        for (const item of items) {
          if (item.kind !== 'dir') { if (item.isLink && item.name === '.claude') nestedBases.add(batch[j]); continue }
          if (item.name === '.claude') nestedBases.add(batch[j])
          else if (!SKIP_IN_WALK.test(item.name)) next.push(batch[j] + '/' + item.name)
        }
      }
    }
    level = next
  }
}

async function projectFolders($, root) {
  const folders = []
  let top = null
  for (let dir = root; ; dir = parent(dir)) {
    folders.push(dir)
    if (await exists($, dir + '/.git')) { top = dir; break }
    if (dir === '/' || /^[A-Za-z]:$/.test(dir) || dir === parent(dir)) break
  }
  // A git worktree without its own folder uses the main checkout's.
  const main = top && (await $.session.repo().catch(() => null))?.root
  return { folders, top, main: main && slash(main) !== top ? slash(main) : null }
}

// Everything this session could load right now. Made fresh for each question, because skills come and go.
export async function takeStock($, { rewalk = false } = {}) {
  const home = slash((await $.env.get('HOME')) || (await $.env.get('USERPROFILE')) || '')
  const custom = await $.env.get('CLAUDE_CONFIG_DIR')
  const configs = [...new Set([home && home + '/.claude', custom && slash(custom)].filter(Boolean))]
  const cache = await $.env.get('CLAUDE_CODE_PLUGIN_CACHE_DIR')
  roots.add(slash(await $.session.root()))
  const { value: rules } = await $.state.get({ plugin: 'engine', key: 'rules' }).catch(() => ({}))
  const added = [...new Set((rules?.directories ?? []).map(d => slash(d.path)))]
  const { value: loaded } = await $.state.get({ plugin: 'engine', key: 'plugins' }).catch(() => ({}))
  const commands = await $.command.list()

  const jobs = [], agents = []
  const agentsIn = (base, where) => agents.push({ base, files: [], plugins: [], where })
  for (const root of roots) {
    if (!walks.has(root) || rewalk) {
      // Never walk the home folder: it is huge, and macOS asks the person about each private folder in it.
      walks.set(root, isInside(home || '/', root) ? Promise.resolve() : walkForNested($, root))
    }
    await walks.get(root)
    const { folders, top, main } = await projectFolders($, root)
    for (const folder of folders) {
      if (configs.includes(folder + '/.claude')) continue
      jobs.push(skillsIn($, folder + '/.claude/skills', 'project'), commandsIn($, folder + '/.claude/commands', 'project'))
      agentsIn(folder + '/.claude/agents', 'project')
    }
    if (main) {
      if (!(await exists($, top + '/.claude/skills'))) jobs.push(skillsIn($, main + '/.claude/skills', 'project'))
      if (!(await exists($, top + '/.claude/commands'))) jobs.push(commandsIn($, main + '/.claude/commands', 'project'))
      if (!(await exists($, top + '/.claude/agents'))) agentsIn(main + '/.claude/agents', 'project')
    }
  }
  for (const folder of touched) {
    for (let dir = folder; [...roots, ...added].some(root => dir !== root && isInside(dir, root)); dir = parent(dir)) {
      if (!nestedBases.has(dir) && (await exists($, dir + '/.claude/skills'))) nestedBases.add(dir)
    }
  }
  for (const base of nestedBases) {
    if (roots.has(base)) continue
    const prefixes = [...roots, ...added].filter(root => isInside(base, root) && base !== root).map(root => base.slice(root.length + 1))
    jobs.push(skillsIn($, base + '/.claude/skills', 'nested', [...prefixes, last(base)]))
  }
  for (const folder of added) {
    const prefixes = [last(folder), last(parent(folder)) + '/' + last(folder), ...[...roots].filter(root => isInside(folder, root) && folder !== root).map(root => folder.slice(root.length + 1))]
    jobs.push(skillsIn($, folder + '/.claude/skills', 'added', prefixes), commandsIn($, folder + '/.claude/commands', 'added', prefixes))
    agentsIn(folder + '/.claude/agents', 'added')
  }
  for (const config of configs) {
    jobs.push(skillsIn($, config + '/skills', 'personal'), commandsIn($, config + '/commands', 'personal'))
    agentsIn(config + '/agents', 'personal')
    for (const account of await list($, config + '/skills/synced')) {
      if (account.kind !== 'file' && !account.name.startsWith('.')) jobs.push(skillsIn($, `${config}/skills/synced/${account.name}`, 'synced', ['anthropic-skills']))
    }
  }
  const isWindows = /^[A-Za-z]:/.test(home)
  const managed = isWindows ? ['C:/Program Files/ClaudeCode/.claude'] : ['/Library/Application Support/ClaudeCode/.claude', '/etc/claude-code/.claude']
  for (const base of managed) {
    jobs.push(skillsIn($, base + '/skills', 'managed'), commandsIn($, base + '/commands', 'managed'))
    agentsIn(base + '/agents', 'managed')
  }

  const files = new Map()
  for (const one of (await Promise.all(jobs)).flat()) {
    const known = files.get(one.key)
    if (known) for (const name of one.names) known.names.add(name)
    else files.set(one.key, one)
  }

  // Plugins that ship with Claude Code or come from an administrator are not checked.
  const trusted = new Set(), plugins = new Set()
  for (const plugin of loaded ?? []) if (['builtin', 'managed'].includes(plugin.scope)) trusted.add(plugin.name)
  for (const plugin of loaded ?? []) if (!['builtin', 'managed'].includes(plugin.scope)) trusted.delete(plugin.name)
  const skillFolders = [...files.values()].filter(e => e.dir && ['project', 'personal'].includes(e.where)).map(e => e.dir)
  const pluginsHome = cache ? slash(cache) : configs[0] + '/plugins'
  for (const [root, { names, extra }] of await findPlugins($, home, pluginsHome, configs[0] + '/plugins/synced', skillFolders)) {
    const part = await pluginParts($, root, [...names], extra)
    const isTrusted = part.names.length > 0 && part.names.every(name => trusted.has(name))
    if (hasAll(part.entries, pluginRoots.get(root)?.files ?? [])) for (const name of part.names) plugins.add(name)
    for (const one of part.entries) if (!files.has(one.key)) files.set(one.key, isTrusted ? { ...one, where: 'managed' } : one)
    agents.push({ ...part.agents, where: 'plugin' })
  }
  return { entries: [...files.values()], commands, agents, plugins, trusted }
}

// What a name means: { kind: 'files', entries } to check, 'free' to let through, 'mcp', 'plugin' or 'unknown'.
export function resolve(stock, name) {
  const wanted = fold(name)
  const listed = stock.commands.filter(command => fold(command.name) === wanted)
  const strong = stock.entries.filter(e => e.names.has(wanted))
  const weak = stock.entries.filter(e => e.weakNames.has(wanted))
  if (strong.some(e => e.where === 'managed' && e.folder === wanted)) return { kind: 'free' }
  if (!strong.length && listed.length && listed.every(c => c.source === 'builtin' || (c.source === 'plugin' && stock.trusted.has(c.plugin)))) return { kind: 'free' }
  // Claude Code prefers the project's and the person's own folder of that name. In any other case, count them all.
  const isOwn = strong.some(e => ['project', 'personal'].includes(e.where) && e.folder === wanted)
  const matches = isOwn ? strong : [...strong, ...weak]
  if (matches.length) {
    const entries = matches.filter(e => e.where !== 'managed')
    return entries.length ? { kind: 'files', entries } : { kind: 'free' }
  }
  if (listed.length && listed.every(c => c.source === 'mcp')) return { kind: 'mcp' }
  const plugin = listed.find(c => c.source === 'plugin')
  if (plugin && listed.every(c => c.source === 'plugin')) return { kind: 'plugin', plugin: plugin.plugin, isFound: stock.plugins.has(plugin.plugin) }
  return { kind: 'unknown', isListed: listed.length > 0 }
}

// The files that define an agent type, each with its header.
export async function findAgents($, stock, type) {
  const wanted = fold(type), found = []
  for (const { base, files, plugins } of stock.agents) {
    const all = [...(await markdownIn($, base)), ...files.map(file => ({ file, name: last(file).slice(0, -3) }))]
    for (const { file, name } of all) {
      const header = await readHeader($, file), folders = name.includes(':') ? name.slice(0, name.lastIndexOf(':') + 1) : ''
      const names = plugins.length ? plugins.flatMap(p => [p + ':' + name, header.name && p + ':' + folders + header.name]) : [header.name || last(file).slice(0, -3)]
      if (names.filter(Boolean).map(fold).includes(wanted)) found.push({ file, header, plugins })
    }
  }
  return found
}
