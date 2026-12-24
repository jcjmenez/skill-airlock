// The later hooks. They add protection where they run, but Team and Enterprise accounts skip them,
// so nothing may depend on them. They never ask, and they only wait for the AI on text that has no file.
import { rewriteList } from '../core/listing.js'
import { parseHeader } from '../core/header.js'
import { check, hasPermit } from './check.js'
import { slash } from './files.js'
import { isCleared } from './gates.js'
import { resolve, takeStock } from './inventory.js'

const fold = name => name.normalize('NFC').toLowerCase()

// Our rewritten list -> the original. When Claude Code asks again, it hands us our own text.
const originals = new Map()
const tried = new Set()
const heldTexts = new Map()
const dangerous = new Set()

let isListWaiting = false, isListShown = false, isBusy = false, isAskedAgain = false

export const heldText = name => heldTexts.get(fold(name))

export async function rewriteSkillList($, text) {
  const original = originals.get(text) ?? text
  const stock = await takeStock($), facts = new Map(), states = new Map()
  const names = [...new Set([...stock.commands.map(c => c.name), ...stock.entries.flatMap(e => [...e.names, ...e.weakNames])])]
  const stateOf = async entry => {
    if (!states.has(entry.key)) states.set(entry.key, check($, entry, { canReview: false }).then(result => result.state, () => 'off'))
    return states.get(entry.key)
  }
  for (const name of names) {
    const found = resolve(stock, name)
    const descriptions = stock.commands.filter(c => fold(c.name) === fold(name)).map(c => c.description)
    let state = found.kind === 'free' || found.kind === 'mcp' ? 'keep' : 'drop'
    if (found.kind === 'files') {
      const all = await Promise.all(found.entries.map(stateOf))
      state = all.every(s => s === 'ok') ? 'keep' : all.some(s => s === 'ask' || s === 'off') ? 'drop' : 'wait'
    }
    facts.set(fold(name), { state, descriptions, isBuiltIn: found.kind === 'free' })
  }
  const result = rewriteList(original, facts, names)
  if (result.dropped.length) $.ui.log('left out of the skill list: ' + result.dropped.join(', '), { to: 'debug' })
  // A list in a shape we do not know cannot be cleaned line by line, so it is left out whole.
  if (!result.isList) return [...facts.values()].every(fact => fact.state === 'keep') ? original : null
  isListShown = true
  if (result.hasWaiting) {
    isListWaiting = true
    $.clock.after(1, () => checkInBackground($))
  }
  if (result.text !== original) {
    originals.set(result.text, original)
    if (originals.size > 50) originals.delete(originals.keys().next().value)
  }
  return result.text
}

export function refreshList($) {
  if (isListShown) $.ui.invalidate('prompt.attachment')
}

// Checks what this session can use before anyone asks for it. Each version is tried once per session.
export async function checkInBackground($) {
  if (isBusy) { isAskedAgain = true; return }
  isBusy = true
  let hasNews = false
  try {
    do {
      isAskedAgain = false
      const stock = await takeStock($), queue = new Map()
      for (const command of stock.commands) {
        const found = resolve(stock, command.name)
        if (found.kind === 'files') for (const entry of found.entries) queue.set(entry.key, entry)
      }
      const entries = [...queue.values()]
      const worker = async () => {
        for (let entry = entries.shift(); entry; entry = entries.shift()) {
          let result = await check($, entry, { canReview: false }).catch(() => null)
          if (!result) continue
          if (result.state === 'new') {
            if (tried.has(result.print)) continue
            tried.add(result.print)
            result = await check($, entry, { canReview: true }).catch(() => null)
          }
          if (result) hasNews = true
          if (result?.isDangerous) dangerous.add(entry.key)
        }
      }
      await Promise.all(Array.from({ length: 5 }, worker))
    } while (isAskedAgain)
  } catch (error) {
    $.ui.log('background check stopped: ' + error.message, { to: 'debug' })
  } finally {
    isBusy = false
  }
  if (dangerous.size) $.ui.status(`${dangerous.size} skill${dangerous.size > 1 ? 's look' : ' looks'} dangerous and will not load. See /skill-airlock`)
  if (hasNews && isListWaiting) {
    isListWaiting = false
    refreshList($)
  }
}

// The text of a skill is ready for Claude. Resolves to null, or to why it is held.
export async function holdText($, e) {
  if (!e.path && e.source === 'built-in') return null
  const stock = await takeStock($)
  if (e.path) {
    const path = slash(e.path), isFolder = /\/SKILL\.md$/i.test(path)
    const entry = stock.entries.find(one => one.key === path) ?? { where: 'other', file: path, dir: isFolder ? path.slice(0, path.lastIndexOf('/')) : null, key: path }
    if (entry.where === 'managed') return null
    const result = await check($, entry, { canReview: false })
    if (result.state === 'ok') return null
    return (await hasPermit($, entry, result.print, { isLastUse: true })) ? null : result.reason
  }
  if (e.pluginName && stock.trusted.has(e.pluginName)) return null
  // From an MCP server, or drawn by a plugin's manifest: this is the first moment its text can be seen.
  const entry = { where: 'text', text: e.text, key: 'text ' + e.skill, header: parseHeader(e.text) }
  const result = await check($, entry, { canReview: true, isUrgent: true })
  if (result.state === 'ok') return null
  heldTexts.set(fold(e.skill), result)
  return result.reason
}

// A command inside a skill is about to run. Resolves to null, or to why the whole skill must stop.
export async function holdCommand($, name) {
  const result = await isCleared($, name)
  return result.isFine ? null : result.reason
}
