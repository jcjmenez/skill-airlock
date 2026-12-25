// The three gates: a typed skill, a skill Claude picked, and a subagent that preloads skills.
// Each resolves to null when it may go ahead, or to the reason it may not.
import { clean } from '../core/text.js'
import { askPerson, check, hasPermit, permitOnce, setChoice } from './check.js'
import { sha256 } from './files.js'
import { findAgents, resolve, takeStock } from './inventory.js'

const BUILT_IN_AGENTS = new Set(['general-purpose', 'explore', 'plan', 'claude', 'claude-code-guide', 'statusline-setup'])

const offered = new Map()

// Claude Code tells us where each agent type comes from when it lists them.
export function heardAgent(name, provider) {
  offered.set(name.toLowerCase(), provider)
}

const isBuiltIn = provider => provider?.plugin === 'engine' && provider.tier === 'core'

// A skill installed a moment ago, or a folder the first look missed, is found by looking again.
async function find($, stock, name) {
  const found = resolve(stock, name)
  if (found.kind !== 'unknown') return { stock, found }
  const fresh = await takeStock($, { rewalk: true })
  return { stock: fresh, found: resolve(fresh, name) }
}

async function passEntry($, name, entry) {
  const result = await check($, entry, { canReview: true, isUrgent: true })
  if (result.state === 'ok') return null
  if (result.state !== 'ask') return result.reason
  const answer = await askPerson($, `Skill "${clean(name, 60)}" needs your OK: ${result.reason}. ${result.evidence ? result.evidence + ' ' : ''}It is in ${clean(entry.dir ?? entry.file, 200)}. Use it`, result.isComplete)
  if (answer === 'always') { await setChoice($, result.print, 'allow'); return null }
  if (answer === 'once') { await permitOnce($, entry, result.print); return null }
  if (answer === 'off') { await setChoice($, result.print, 'off'); return 'you kept it off' }
  return 'it needs your OK: ' + result.reason
}

// A skill that runs as an agent loads the skills that agent preloads, and no event fires for those.
async function passAgent($, stock, type, seen) {
  if (seen.has('agent ' + type)) return null
  seen.add('agent ' + type)
  const files = await findAgents($, stock, type)
  if (!files.length) {
    if (BUILT_IN_AGENTS.has(type.toLowerCase()) || isBuiltIn(offered.get(type.toLowerCase()))) return null
    const answer = await askPerson($, `The file of agent "${clean(type, 60)}" was not found, so the skills it loads cannot be checked. Use it`, false)
    return answer === 'once' ? null : `the file of agent "${clean(type, 60)}" was not found, so the skills it loads cannot be checked`
  }
  for (const { file, header, plugins } of files) {
    if (header.problem && /skills|\\/.test(header.raw)) {
      const print = await sha256('agent ' + header.raw), saved = await $.store.get('agent:' + print).catch(() => undefined)
      if (saved !== 'allow') {
        const answer = await askPerson($, `Agent "${clean(type, 60)}" may load skills, but ${header.problem}, so they cannot be checked. It is ${clean(file, 200)}. Use it`, true)
        if (answer === 'always') await $.store.set('agent:' + print, 'allow').catch(() => {})
        else if (answer !== 'once') return `${header.problem}, so the skills agent "${clean(type, 60)}" loads cannot be checked`
      }
      continue
    }
    for (const skill of header.skills) {
      const names = [skill, ...plugins.map(plugin => plugin + ':' + skill)].filter(name => resolve(stock, name).kind !== 'unknown')
      if (!names.length) {
        const answer = await askPerson($, `Agent "${clean(type, 60)}" loads the skill "${clean(skill, 60)}", whose files were not found. Use it`, false)
        if (answer !== 'once') return `it loads the skill "${clean(skill, 60)}", whose files were not found`
      }
      for (const name of names) {
        const why = await passSkill($, stock, name, seen)
        if (why) return `it loads the skill "${clean(skill, 60)}", and ${why}`
      }
    }
  }
  return null
}

async function passSkill($, stock, name, seen) {
  if (seen.has('skill ' + name)) return null
  seen.add('skill ' + name)
  const { stock: current, found } = await find($, stock, name)
  if (found.kind === 'free' || found.kind === 'mcp') return null
  if (found.kind !== 'files') return 'its files were not found, so it cannot be checked'
  for (const entry of found.entries) {
    const why = await passEntry($, name, entry)
    if (why) return why
    const { agent, context } = entry.header
    const type = agent || (context ? 'general-purpose' : '')
    const whyAgent = type ? await passAgent($, current, type, seen) : null
    if (whyAgent) return `it runs as agent "${clean(type, 60)}": ${whyAgent}`
  }
  return null
}

// "/good /bad 123": at the terminal prompt Claude Code loads each skill named at the start of the line.
function leadingNames(stock, args) {
  const known = [...stock.commands.map(c => c.name), ...stock.entries.flatMap(e => [...e.names, ...e.weakNames])]
  const names = []
  for (let rest = args.trim(); rest.startsWith('/'); ) {
    const text = rest.slice(1).toLowerCase()
    const name = known.filter(n => text.startsWith(n.toLowerCase()) && /^(?:\s|$)/.test(text.slice(n.length))).sort((a, b) => b.length - a.length)[0]
    if (!name) break
    names.push(name)
    rest = rest.slice(1 + name.length).trim()
  }
  return names
}

export async function gateTyped($, command, args) {
  let stock
  try {
    stock = await takeStock($)
  } catch (error) {
    // Built-in commands must keep working, whatever goes wrong here.
    const listed = (await $.command.list()).filter(c => c.name === command)
    if (listed.length && listed.every(c => c.source === 'builtin') && !args.trim().startsWith('/')) return null
    throw error
  }
  const seen = new Set(), typed = [command, ...leadingNames(stock, args)]
  $.ui.log('gate: typed ' + typed.map(name => '/' + clean(name, 60)).join(' '), { to: 'debug' })
  for (const name of typed) {
    const { stock: current, found } = await find($, stock, name)
    if (found.kind === 'plugin') {
      // Maybe a command drawn by code, which has no file. Any text it has is checked when it is ready.
      if (found.isFound) continue
      const answer = await askPerson($, `The files of "/${clean(name, 60)}", from plugin "${clean(found.plugin ?? 'unknown', 60)}", were not found, so it cannot be checked. Use it`, false)
      if (answer === 'once') continue
      return { name, why: 'its files were not found, so it cannot be checked' }
    }
    const why = await passSkill($, current, name, seen)
    if (why) return { name, why }
  }
  return null
}

export async function gatePicked($, name) {
  $.ui.log('gate: Claude picked ' + clean(name, 60), { to: 'debug' })
  return passSkill($, await takeStock($), name, new Set())
}

export async function gateAgent($, e) {
  // A fork copies the conversation it comes from, and built-in agents never preload skills.
  if (e.fork || isBuiltIn(e.provider)) return null
  // A teammate started without a role has no definition, so it preloads nothing.
  if (e.isTeammate && e.subagentType === 'teammate') return null
  $.ui.log('gate: starting agent ' + clean(e.subagentType, 60), { to: 'debug' })
  return passAgent($, await takeStock($), e.subagentType, new Set())
}

// Whether every folder behind a name is already fine. Used where nobody may be asked and the AI may not be awaited.
export async function isCleared($, name) {
  const stock = await takeStock($), found = resolve(stock, name)
  if (found.kind === 'free') return { isFine: true }
  if (found.kind !== 'files') return { isFine: false, reason: 'its files were not found, so it cannot be checked' }
  for (const entry of found.entries) {
    const result = await check($, entry, { canReview: false })
    if (result.state !== 'ok' && !(await hasPermit($, entry, result.print))) return { isFine: false, reason: result.reason }
  }
  return { isFine: true }
}
