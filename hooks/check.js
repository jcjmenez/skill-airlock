// Checks one skill, remembers the result, and asks the user when needed.
import { conclude, explain, KINDS_SCHEMA, KINDS_SYSTEM, kindsPrompt, locate, MOST_SORTED, prompt, readAnswer, readKinds, SCHEMA, SECOND_SYSTEM, split, SYSTEM } from '../core/review.js'
import { scan } from '../core/scan.js'
import { clean } from '../core/text.js'
import { parseHeader } from '../core/header.js'
import { readSkill } from './files.js'

const AT_ONCE = 5
const TIMEOUT = 60000
const ONCE_LASTS = 120000

export const ANSWERS = { once: 'Use it once', always: 'Always allow this version', off: 'Keep it off' }

// Results whose saving failed. They still count for this session.
const unsaved = new Map()
const running = new Map()
const permits = new Map()

let active = 0
const waitingFirst = [], waitingLater = []

async function load($, key) {
  if (unsaved.has(key)) return unsaved.get(key)
  return $.store.get(key).catch(() => undefined)
}

async function save($, key, value) {
  try {
    await $.store.set(key, value)
    unsaved.delete(key)
  } catch {
    unsaved.set(key, value)
  }
}

async function forget($, key) {
  unsaved.delete(key)
  await $.store.delete(key).catch(() => unsaved.set(key, undefined))
}

// At most five reviews at a time, and one that somebody is waiting for goes ahead of the background ones.
async function takeTurn(isUrgent) {
  if (active >= AT_ONCE) await new Promise(done => (isUrgent ? waitingFirst : waitingLater).push(done))
  else active++
}

function giveTurn() {
  const next = waitingFirst.shift() ?? waitingLater.shift()
  if (next) next()
  else active--
}

async function askReviewer($, about, isUrgent) {
  await takeTurn(isUrgent)
  try {
    const reply = await $.model.complete({ model: 'haiku', system: about.doubt ? SECOND_SYSTEM : SYSTEM, prompt: prompt({ ...about, code: crypto.randomUUID() }), schema: SCHEMA, maxTokens: 500, timeoutMs: TIMEOUT })
    const answer = reply.isAnswered ? readAnswer(reply.text) : null
    // Only in the debug log: which words led to the verdict, to look into false alarms.
    if (answer?.verdict !== 'ok') $.ui.log('reviewer: ' + JSON.stringify(answer ?? { unclear: reply.isAnswered ? 'no clear verdict' : reply.reason }), { to: 'debug' })
    return answer
  } catch {
    return null
  } finally {
    giveTurn()
  }
}

// Many a "review" is a doubt that the skill's purpose explains. So it only counts when a second look, which is asked
// about that doubt, agrees. Without a clear second answer the first one stands.
async function askTwice($, about, isUrgent) {
  const first = await askReviewer($, about, isUrgent)
  if (first?.verdict !== 'review') return first
  const last = (await askReviewer($, { ...about, doubt: first }, isUrgent)) ?? first
  return { ...last, place: locate(last.quote, about.part) ?? locate(first.quote, about.part) }
}

// Only for the wording of the question, once it is clear that there will be one. Null when it fails: then the question
// gives the reviewer's own reason.
async function sortDoubts($, header, doubts, isUrgent) {
  await takeTurn(isUrgent)
  try {
    const reply = await $.model.complete({ model: 'haiku', system: KINDS_SYSTEM, prompt: kindsPrompt({ header, doubts }), schema: KINDS_SCHEMA, maxTokens: 500, timeoutMs: 20000 })
    return reply.isAnswered ? readKinds(reply.text, doubts.length) : null
  } catch {
    return null
  } finally {
    giveTurn()
  }
}

async function review($, skill, entry, isUrgent) {
  const header = entry.text === undefined ? parseHeader(new TextDecoder().decode(skill.files.find(f => f.name === skill.main)?.bytes ?? new Uint8Array())) : parseHeader(entry.text)
  const { flags, notes, texts, isTooLong } = scan({ ...skill, header, isPluginRoot: entry.isPluginRoot })
  // Too much text is held by the fixed rules, so reading a part of it would only cost the user.
  // The main file goes first, so its start is always in part 1.
  const main = texts.find(t => t.name === skill.main), ordered = main ? [main, ...texts.filter(t => t !== main)] : texts
  const parts = isTooLong ? [] : split(ordered), names = skill.files.map(f => f.name)
  const answers = await Promise.all(parts.map((part, index) =>
    askTwice($, { part, index, count: parts.length, header, notes: [...notes, ...flags], names, main: main?.text }, isUrgent)))
  const result = conclude({ flags, answers })
  if (result.verdict !== 'review') return result
  const { doubts } = result, kinds = doubts.length ? await sortDoubts($, header, doubts.slice(0, MOST_SORTED), isUrgent) : null
  return { verdict: 'review', ...explain({ flags, doubts, kinds, texts }) }
}

// Shares a check that is already running, and runs its own if that one was cut short.
async function reviewOnce($, skill, entry, isUrgent) {
  const shared = running.get(skill.print)
  if (shared) {
    const result = await shared.catch(() => null)
    if (result && result.verdict !== 'unchecked') return result
  }
  const own = review($, skill, entry, isUrgent)
  running.set(skill.print, own)
  try {
    const result = await own
    if (result.verdict !== 'unchecked') await save($, 'seen:' + skill.print, { ...result, at: await $.clock.now() })
    return result
  } finally {
    if (running.get(skill.print) === own) running.delete(skill.print)
  }
}

// state: 'ok', 'ask' (needs the user's OK), 'off' (dangerous, turned off, or could not be checked), 'new'.
export async function check($, entry, { canReview, isUrgent = false }) {
  const skill = await readSkill($, entry), { print, isComplete } = skill
  const about = { entry, print, isComplete }
  const choice = await load($, 'user:' + print)
  if (choice === 'allow') return { ...about, state: 'ok', reason: 'allowed by you' }
  if (choice === 'off') return { ...about, state: 'off', reason: 'you turned it off' }
  let result = await load($, 'seen:' + print)
  if (!result && !canReview) return { ...about, state: 'new', reason: 'not checked yet' }
  result ??= await reviewOnce($, skill, entry, isUrgent)
  if (result.verdict === 'ok') return { ...about, state: 'ok', reason: 'nothing suspicious found' }
  if (result.verdict === 'review') return { ...about, state: 'ask', reason: result.reason, evidence: result.evidence ?? '' }
  if (result.verdict === 'block') return { ...about, state: 'off', isDangerous: true, reason: 'it looks dangerous: ' + result.reason }
  return { ...about, state: 'off', reason: 'it could not be checked: ' + result.reason }
}

export async function setChoice($, print, choice) {
  if (choice) await save($, 'user:' + print, choice)
  else await forget($, 'user:' + print)
}

export async function forgetResult($, print) {
  await forget($, 'user:' + print)
  await forget($, 'seen:' + print)
}

const permitKey = (entry, print) => entry.key + '\0' + print

export async function permitOnce($, entry, print) {
  permits.set(permitKey(entry, print), (await $.clock.now()) + ONCE_LASTS)
}

// The later hooks run after a gate, so they accept what the user has just allowed once, while the files still match.
export async function hasPermit($, entry, print, { isLastUse = false } = {}) {
  const key = permitKey(entry, print), until = permits.get(key)
  if (until === undefined) return false
  if (isLastUse) permits.delete(key)
  return (await $.clock.now()) < until
}

// Resolves to 'once', 'always', 'off', or 'none' when nobody picked an answer. The desktop app also lets people type one:
// that is never a yes, but it may be a question, so it is not remembered as a no either.
export async function askPerson($, question, canAlways) {
  const options = [ANSWERS.once, ...(canAlways ? [ANSWERS.always] : []), ANSWERS.off]
  // The desktop app draws "[words](address)" as a link that shows only the words, so a skill could hide its address. After
  // the cleaning, which could bring the two halves together.
  const shown = clean(question, 1200).replaceAll('](', '] (')
  const answer = await $.ui.ask(shown + '?', { options, header: 'Skill check' }).catch(() => null)
  return Object.keys(ANSWERS).find(key => ANSWERS[key] === answer) ?? 'none'
}
