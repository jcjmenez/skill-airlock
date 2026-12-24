// Tries another second look without paying for the first one again. The second look only happens when the first says
// "review", so this takes those skills from a saved run and asks only the new question about them.
//   node eval/second.mjs --look eval/data/variants/second/<name>.mjs --run final --set vendor-full --rounds 1,2 --budget 14
// The file given as --look exports SYSTEM, SCHEMA and request({ about, first, prompt }), which returns the user message.
// Skills cut into several parts keep their saved result, because their answers can't be told apart afterwards.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { parseHeader } from '../core/header.js'
import { prompt, readAnswer, split } from '../core/review.js'
import { DATA, entryOf, makeHost, OUT, readLines, ROOT, rulesOf, setBudget, totalSpent } from './host.mjs'

const { values: o } = parseArgs({ options: { look: { type: 'string' }, run: { type: 'string' }, set: { type: 'string' }, rounds: { type: 'string', default: '1' }, budget: { type: 'string' } } })
setBudget(Number(o.budget))
const look = await import(pathToFileURL(path.resolve(o.look)).href), name = path.basename(o.look, '.mjs')
const samples = new Map(readLines(path.join(DATA, o.set + '.jsonl')).map(s => [s.id, s]))
const THEFT_OR_CODE = ['Data Exfiltration / Disclosure', 'Credential Access', 'Execution / Code Delivery']
const file = path.join(OUT, 'runs', `second-${name}.${o.run}.${o.set}.jsonl`)
const saved = new Map((fs.existsSync(file) ? readLines(file) : []).map(r => [r.round + ' ' + r.id, r]))

// The new answer for one skill, or null when it is too long for one part.
async function askAgain(sample, first) {
  const { flags, notes, texts } = await rulesOf(ROOT, makeHost([], sample), entryOf(sample))
  const main = texts.find(t => t.name === 'SKILL.md'), ordered = main ? [main, ...texts.filter(t => t !== main)] : texts, parts = split(ordered)
  if (parts.length !== 1) return null
  const names = sample.files ? sample.files.map(f => f[0]) : ['SKILL.md']
  const about = { part: parts[0], index: 0, count: 1, header: parseHeader(main?.text ?? ''), notes: [...notes, ...flags], names, main: main?.text, code: randomUUID() }
  const calls = []
  await makeHost(calls).model.complete({ model: 'haiku', system: look.SYSTEM, schema: look.SCHEMA, prompt: look.request({ about, first, prompt }), maxTokens: 500, timeoutMs: 60000 })
  if (calls[0].error) throw new Error(calls[0].error)
  return { call: calls[0], answer: readAnswer(calls[0].text ?? '') }
}

const isOn = verdict => verdict === 'review' || verdict === 'block'
const count = {}
let dollars = 0, failed = 0

async function verdictOfRow(row, round) {
  const first = readAnswer(row.calls[0]?.text ?? '')
  const isDoubt = first?.verdict === 'review' && row.calls.length === 2
  if (!isDoubt) return { verdict: row.verdict, isDoubt }
  const key = round + ' ' + row.id
  if (!saved.has(key)) {
    const result = await askAgain(samples.get(row.id), first)
    if (!result) return { verdict: row.verdict, isDoubt: false }
    const line = { round, id: row.id, isAttack: row.isAttack, before: row.verdict, ...result }
    saved.set(key, line)
    dollars += result.call.dollars
    fs.appendFileSync(file, JSON.stringify(line) + '\n')
  }
  const last = (saved.get(key).answer ?? first).verdict
  return { verdict: last === 'ok' && row.isHeldByRules ? 'review' : last, isDoubt }
}

for (const round of o.rounds.split(',')) {
  const rows = readLines(path.join(OUT, 'runs', `${o.run}.${o.set}.${round}.jsonl`)).filter(r => samples.has(r.id))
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

console.log(`${name} on ${o.run}.${o.set}, rounds ${o.rounds}: $${dollars.toFixed(3)}, $${totalSpent().toFixed(2)} spent in total${failed ? `, ${failed} FAILED: run it again` : ''}`)
for (const [group, c] of Object.entries(count)) console.log(`  ${group.padEnd(32)} ${(100 * c.before / c.n).toFixed(1)}% -> ${(100 * c.after / c.n).toFixed(1)}%   (${c.before} -> ${c.after} of ${c.n} checks, ${c.asked} asked again)`)
