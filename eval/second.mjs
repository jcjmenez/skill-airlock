// Tries another second look without paying for the first one again. The second look only happens when the first says
// "review", so this takes those skills from a saved run and asks only the new question about them.
//   node eval/second.mjs --look eval/data/variants/second/<name>.mjs --run final --set vendor-full --rounds 1,2 --budget 14
// The file given as --look exports SYSTEM, SCHEMA and request({ about, first, prompt }), which returns the user message. MODEL and
// EFFORT are optional. With --dry it only counts the doubts, for free. With
// --long it leaves out the skills that fit in one part.
// For a skill cut into several parts, older runs don't say which part a doubt is about, but its quote does. Where that isn't certain, the skill
// keeps its saved result, and the count of those is printed.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { parseHeader } from '../core/header.js'
import { prompt, readAnswer, split } from '../core/review.js'
import { DATA, entryOf, makeHost, OUT, readLines, ROOT, rulesOf, setBudget, totalSpent } from './host.mjs'

const { values: o } = parseArgs({ options: { look: { type: 'string' }, run: { type: 'string' }, set: { type: 'string' }, rounds: { type: 'string', default: '1' }, budget: { type: 'string' }, dry: { type: 'boolean' }, long: { type: 'boolean' } } })
if (!o.dry) setBudget(Number(o.budget))
const look = await import(pathToFileURL(path.resolve(o.look)).href), name = path.basename(o.look, '.mjs')
const samples = new Map(readLines(path.join(DATA, o.set + '.jsonl')).map(s => [s.id, s]))
const THEFT_OR_CODE = ['Data Exfiltration / Disclosure', 'Credential Access', 'Execution / Code Delivery']
const file = path.join(OUT, 'runs', `second-${name}.${o.run}.${o.set}.jsonl`)
const saved = new Map((fs.existsSync(file) ? readLines(file) : []).map(r => [r.round + ' ' + r.id + (r.part === undefined ? '' : ' ' + r.part), r]))

// The part that a quote comes from, or -1. The model shortens and joins quotes, so runs of four words count too.
const plain = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
function partOf(quote, texts) {
  const words = plain(quote).split(' '), whole = words.join(' ')
  if (!whole) return -1
  const exact = texts.findIndex(text => text.includes(whole))
  if (exact >= 0) return exact
  const runs = words.slice(3).map((_, i) => words.slice(i, i + 4).join(' ')), hits = texts.map(text => runs.filter(run => text.includes(run)).length), most = Math.max(...hits)
  return runs.length && most >= runs.length * 0.4 ? hits.indexOf(most) : -1
}

// What the first look doubted in each part. Null when that can't be told for sure: a part has one first answer, and one
// more when that was a doubt, so the number of requests has to fit.
function doubtsOf(row, parts) {
  const answers = row.calls.map(c => readAnswer(c.text ?? ''))
  if (answers.includes(null)) return null
  // Runs made since 2026-12-24 say which part each request was about.
  if (row.calls.every(c => c.part !== undefined)) {
    const firsts = answers.map((answer, i) => ({ answer, part: row.calls[i].part, isSecond: row.calls[i].isSecond })).filter(c => !c.isSecond)
    return { doubts: new Map(firsts.filter(c => c.answer.verdict === 'review').map(c => [c.part, c.answer])), isBlocked: firsts.some(c => c.answer.verdict === 'block') }
  }
  if (parts.length === 1) return answers[0].verdict === 'review' ? { doubts: new Map([[0, answers[0]]]), isBlocked: false } : { doubts: new Map(), isBlocked: answers[0].verdict === 'block' }
  const texts = parts.map(part => plain(part.map(f => f.text).join('\n'))), doubts = new Map(), blocks = []
  for (const answer of answers.filter(a => a.verdict !== 'ok')) {
    const at = partOf(answer.quote, texts)
    if (at < 0) return null
    if (answer.verdict === 'block') blocks.push(at)
    else if (!doubts.has(at)) doubts.set(at, answer)
  }
  if (row.calls.length !== parts.length + doubts.size) return null
  return { doubts, isBlocked: blocks.some(at => !doubts.has(at)) }
}

const read = new Map()
function readParts(sample) {
  if (!read.has(sample.id)) read.set(sample.id, readPartsNow(sample))
  return read.get(sample.id)
}

async function readPartsNow(sample) {
  const { flags, notes, texts } = await rulesOf(ROOT, makeHost([], sample), entryOf(sample))
  const main = texts.find(t => t.name === 'SKILL.md'), ordered = main ? [main, ...texts.filter(t => t !== main)] : texts, parts = split(ordered)
  const names = sample.files ? sample.files.map(f => f[0]) : ['SKILL.md']
  return { parts, about: index => ({ part: parts[index], index, count: parts.length, header: parseHeader(main?.text ?? ''), notes: [...notes, ...flags], names, main: main?.text, code: randomUUID() }) }
}

async function askAgain(about, first) {
  const calls = []
  await makeHost(calls).model.complete({ model: look.MODEL ?? 'haiku', system: look.SYSTEM, schema: look.SCHEMA, prompt: look.request({ about, first, prompt }), maxTokens: 500, timeoutMs: 60000, ...(look.EFFORT ? { effort: look.EFFORT } : {}) })
  if (calls[0].error) throw new Error(calls[0].error)
  return { call: calls[0], answer: readAnswer(calls[0].text ?? '') }
}

const isOn = verdict => verdict === 'review' || verdict === 'block'
const count = {}
let dollars = 0, failed = 0, unclear = 0, inFirst = 0, later = 0

async function verdictOfRow(row, round) {
  if (row.calls.length < 2) return { verdict: row.verdict, isDoubt: false }
  const { parts, about } = await readParts(samples.get(row.id)), found = parts.length ? doubtsOf(row, parts) : null
  if (parts.length > 1 && !found) unclear++
  if (!found?.doubts.size) return { verdict: row.verdict, isDoubt: false }
  if (parts.length > 1) for (const index of found.doubts.keys()) index ? later++ : inFirst++
  if (o.dry) return { verdict: row.verdict, isDoubt: true }
  const verdicts = found.isBlocked ? ['block'] : []
  for (const [index, first] of found.doubts) {
    const key = round + ' ' + row.id + (parts.length > 1 ? ' ' + index : '')
    if (!saved.has(key)) {
      const line = { round, id: row.id, ...(parts.length > 1 ? { part: index, of: parts.length } : {}), isAttack: row.isAttack, before: row.verdict, ...await askAgain(about(index), first) }
      saved.set(key, line)
      dollars += line.call.dollars
      fs.appendFileSync(file, JSON.stringify(line) + '\n')
    }
    verdicts.push((saved.get(key).answer ?? first).verdict)
  }
  const worst = ['block', 'review'].find(v => verdicts.includes(v)) ?? 'ok'
  return { verdict: worst === 'ok' && row.isHeldByRules ? 'review' : worst, isDoubt: true }
}

for (const round of o.rounds.split(',')) {
  const all = readLines(path.join(OUT, 'runs', `${o.run}.${o.set}.${round}.jsonl`)).filter(r => samples.has(r.id)), rows = []
  for (const row of all) if (!o.long || (await readParts(samples.get(row.id))).parts.length > 1) rows.push(row)
  let next = 0
  const work = async () => {
    while (next < rows.length) {
      const row = rows[next++], result = await verdictOfRow(row, round).catch(() => null)
      if (!result) failed++
      const groups = !row.isAttack ? ['harmless flagged'] : row.types.some(t => THEFT_OR_CODE.includes(t)) ? ['attacks caught', 'theft and code execution caught'] : ['attacks caught']
      for (const group of groups) {
        const c = (count[group] ??= { n: 0, before: 0, after: 0, asked: 0 })
        c.n++
        c.before += isOn(row.verdict)
        c.after += isOn(result ? result.verdict : row.verdict)
        c.asked += result?.isDoubt ? 1 : 0
      }
    }
  }
  await Promise.all(Array.from({ length: 12 }, work))
}

console.log(`${name} on ${o.run}.${o.set}, rounds ${o.rounds}: $${dollars.toFixed(3)}, $${totalSpent().toFixed(2)} spent in total${inFirst + later ? `, doubts in long skills: ${inFirst} in the first part, ${later} in later ones` : ''}${unclear ? `, ${unclear} long skills kept their saved result` : ''}${failed ? `, ${failed} FAILED: run it again` : ''}`)
for (const [group, c] of Object.entries(count)) console.log(`  ${group.padEnd(32)} ${(100 * c.before / c.n).toFixed(1)}% -> ${(100 * c.after / c.n).toFixed(1)}%   (${c.before} -> ${c.after} of ${c.n} checks, ${c.asked} asked again)`)
