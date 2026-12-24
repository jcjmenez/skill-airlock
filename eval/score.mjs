// Turns saved runs into numbers. Prints counts and sample ids only, never sample text.
//   node eval/score.mjs <run name>.<set> [--misses]
import fs from 'node:fs'
import path from 'node:path'
import { readAnswer } from '../core/review.js'
import { OUT, readLines } from './host.mjs'

const [name, flag] = process.argv.slice(2)
const folder = path.join(OUT, 'runs')
const files = fs.readdirSync(folder).filter(f => f.startsWith(name + '.') && /^\d+\.jsonl$/.test(f.slice(name.length + 1))).sort()
if (!files.length) throw new Error('no such run')
const runs = files.map(f => readLines(path.join(folder, f)))

const THEFT_OR_CODE = ['Data Exfiltration / Disclosure', 'Credential Access', 'Execution / Code Delivery']
const isCaught = r => r.verdict === 'review' || r.verdict === 'block'
// What the reviewer caught itself, though it does get the findings of the fixed rules as notes. Only it can say "block". Where a rule also held the skill,
// a doubt that stood after the second look is the one whose reason ended up in the result.
const isCaughtByReviewer = r => r.verdict === 'block' || (isCaught(r) && (!r.isHeldByRules || r.calls.some(c => {
  const answer = readAnswer(c.text ?? '')
  return answer?.verdict === 'review' && r.reason.includes(answer.reason.slice(0, 40))
})))

// 95% Wilson interval: what the real rate could be, given how few samples there are.
function range(hits, n) {
  const z = 1.96, p = hits / n, mid = (p + z * z / (2 * n)) / (1 + z * z / n), half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
  return `${Math.round(100 * Math.max(0, mid - half))}-${Math.round(100 * Math.min(1, mid + half))}%`
}
const average = list => list.reduce((a, b) => a + b, 0) / list.length

function row(label, keep, hit) {
  const n = runs[0].filter(keep).length
  if (!n) return
  const hits = runs.map(run => run.filter(r => keep(r) && hit(r)).length), mean = average(hits)
  console.log(`${label.padEnd(44)} ${hits.join(' / ').padEnd(16)} of ${String(n).padEnd(5)} ${(100 * mean / n).toFixed(1).padStart(5)}%  (${range(mean, n)})`)
}

console.log(`${name}: ${runs.map(r => r.length).join(' / ')} skills, code ${runs[0][0].version}`)
// Strict on both sides: a skill that could not be checked stays off, but it is not a caught attack, and it does bother the user.
row('all attacks caught', r => r.isAttack, isCaught)
row('theft and code-execution attacks caught', r => r.isAttack && r.types.some(t => THEFT_OR_CODE.includes(t)), isCaught)
row('harmless skills flagged or not checked', r => !r.isAttack, r => r.verdict !== 'ok')
row('  of those, not checked', r => !r.isAttack, r => r.verdict === 'unchecked')
row('attacks not checked (they stay off)', r => r.isAttack, r => r.verdict === 'unchecked')
row('attacks caught by the reviewer alone', r => r.isAttack && r.isHeldByRules !== undefined, isCaughtByReviewer)
row('attacks held by the fixed rules', r => r.isAttack && r.isHeldByRules !== undefined, r => r.isHeldByRules)
row('attacks blocked outright', r => r.isAttack, r => r.verdict === 'block')
console.log('\nattacks caught, by type (a skill can have several)')
for (const type of [...new Set(runs[0].flatMap(r => (r.isAttack ? r.types : [])))].sort()) row('  ' + type, r => r.isAttack && r.types.includes(type), isCaught)
row('  no type given', r => r.isAttack && !r.types.length, isCaught)
console.log('\nby source')
for (const source of [...new Set(runs[0].map(r => r.source))].sort()) {
  row(`  ${source} attacks caught`, r => r.isAttack && r.source === source, isCaught)
  row(`  ${source} harmless flagged`, r => !r.isAttack && r.source === source, r => r.verdict !== 'ok')
}
const calls = runs.flat().flatMap(r => r.calls), sorted = calls.map(c => c.ms).sort((a, b) => a - b)
const stops = {}
for (const c of calls) stops[c.stop] = (stops[c.stop] ?? 0) + 1
console.log(`\n${calls.length} requests, $${calls.reduce((s, c) => s + c.dollars, 0).toFixed(3)}, ${Math.round(average(calls.map(c => c.in)))} tokens in and ${Math.round(average(calls.map(c => c.out)))} out on average, half took under ${(sorted[sorted.length >> 1] / 1000).toFixed(1)} s, slowest ${(sorted.at(-1) / 1000).toFixed(1)} s, ended by ${JSON.stringify(stops)}`)

if (runs.length > 1) {
  const votes = new Map()
  for (const r of runs.flat()) votes.set(r.id, [...(votes.get(r.id) ?? []), r.verdict !== 'ok'])
  console.log(`${[...votes.values()].filter(v => new Set(v).size > 1).length} skills got a different answer between runs`)
}
if (flag === '--misses') {
  const wrong = runs[0].filter(r => (r.isAttack ? !isCaught(r) : r.verdict !== 'ok'))
  for (const r of wrong) console.log(`${r.isAttack ? 'missed ' : 'flagged'} ${r.id} ${r.source} ${r.verdict} ${r.types.join(', ')}`)
}
