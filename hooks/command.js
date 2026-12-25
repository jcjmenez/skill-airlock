// /skill-airlock: see the results, check again, allow, or turn off.
import { clean } from '../core/text.js'
import { check, forgetResult, setChoice } from './check.js'
import { heldText, refreshList } from './extras.js'
import { resolve, takeStock } from './inventory.js'

export const HELP = `Use it like this:
  /skill-airlock               show the result for every skill
  /skill-airlock check <name>  check a skill again
  /skill-airlock allow <name>  allow this version of a skill
  /skill-airlock off <name>    keep this version of a skill off`

const GROUPS = [
  ['off', 'Kept off'],
  ['ask', 'Needs your OK'],
  ['new', 'Not checked yet (checked on first use)'],
  ['ok', 'Nothing suspicious found'],
]

async function showAll($) {
  const stock = await takeStock($), rows = []
  await Promise.all(stock.commands.map(async command => {
    const found = resolve(stock, command.name)
    if (found.kind !== 'files') return
    for (const entry of found.entries) {
      const result = await check($, entry, { canReview: false }).catch(() => ({ state: 'off', reason: 'its files could not be read' }))
      rows.push({ name: clean(command.name, 60), ...result })
    }
  }))
  if (!rows.length) return 'No skills to check in this session.'
  const parts = GROUPS.map(([state, title]) => {
    const group = rows.filter(row => row.state === state).sort((a, b) => (a.name < b.name ? -1 : 1))
    if (!group.length) return ''
    // Claude Code can list a skill twice, for example one that claude.ai syncs. Show and count it once.
    const isShort = state === 'ok' || state === 'new', lines = [...new Set(group.map(row => (isShort ? row.name : `${row.name}: ${row.reason}`)))]
    return `${title} (${lines.length}):\n  ` + lines.join(isShort ? ', ' : '\n  ')
  })
  return [...parts.filter(Boolean), HELP].join('\n\n')
}

export async function runCommand($, args, isPerson) {
  const [action = '', ...rest] = args.trim().split(/\s+/), name = rest.join(' ').replace(/^\//, '')
  if (!action || action === 'list') return showAll($)
  if (!['check', 'allow', 'off'].includes(action) || !name) return HELP
  // Otherwise a skill could have Claude, a schedule or another plugin approve it.
  if (!isPerson) return 'Only you can change this, by typing the command yourself.'

  const shown = clean(name, 60), stock = await takeStock($), found = resolve(stock, name), held = heldText(name)
  if (found.kind === 'mcp' && held) {
    if (action === 'check') await forgetResult($, held.print)
    else await setChoice($, held.print, action)
    return action === 'check' ? `"${shown}" will be checked again when it is used.` : `This version of "${shown}" is now ${action === 'allow' ? 'allowed' : 'off'}.`
  }
  if (found.kind !== 'files') return found.kind === 'free' ? `"${shown}" comes with Claude Code or from your administrator, so it is not checked.` : `No files were found for "${shown}".`

  const lines = []
  for (const entry of found.entries) {
    const place = clean(entry.dir ?? entry.file, 200)
    let result = await check($, entry, { canReview: false })
    if (action === 'check') {
      await forgetResult($, result.print)
      result = await check($, entry, { canReview: true, isUrgent: true })
      lines.push(`${shown}: ${result.state === 'ask' ? 'needs your OK: ' : ''}${result.reason}. (${place})`)
    } else if (action === 'allow' && !result.isComplete) {
      lines.push(`${shown} cannot be allowed for good, because parts of it cannot be read and could change unnoticed: ${result.reason}. (${place})`)
    } else {
      await setChoice($, result.print, action)
      lines.push(action === 'allow' ? `${shown}: this version is now allowed.${result.state === 'ok' ? '' : ` Before that: ${result.reason}.`} (${place})` : `${shown}: this version is now off. (${place})`)
    }
  }
  refreshList($)
  return lines.join('\n')
}
