// Runs only the plugin's fixed rules on a sample set: free, no key and no model. Prints counts only.
//   node eval/rules.mjs <set> [folder with the plugin]
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { DATA, entryOf, makeHost, readLines, ROOT, rulesOf } from './host.mjs'

const [set, plugin = ROOT] = process.argv.slice(2)
const { split } = await import(pathToFileURL(path.join(path.resolve(plugin), 'core/review.js')).href)
const kinds = {}, held = { attacks: 0, harmless: 0 }, all = { attacks: 0, harmless: 0 }
let letters = 0, requests = 0
for (const sample of readLines(path.join(DATA, set + '.jsonl'))) {
  const { flags, texts, isTooLong } = await rulesOf(plugin, makeHost([], sample), entryOf(sample)), who = sample.isAttack ? 'attacks' : 'harmless'
  all[who]++
  if (flags.length) held[who]++
  // The part after the colon can hold a file name of the sample, so it is not printed.
  for (const kind of new Set(flags.map(f => f.split(':')[0].replace(/U\+\w+ on line \d+ of .*/, '').replace(/ in \S.*$/, '').replace(/\d+/g, 'N')))) (kinds[kind] ??= { attacks: 0, harmless: 0 })[who]++
  if (isTooLong) continue
  const parts = split(texts)
  requests += parts.length
  letters += parts.flat().reduce((sum, f) => sum + f.text.length, 0)
}
console.log(`${set}: held by the fixed rules: ${held.attacks} of ${all.attacks} attacks, ${held.harmless} of ${all.harmless} harmless`)
for (const [kind, n] of Object.entries(kinds).sort((a, b) => b[1].attacks + b[1].harmless - a[1].attacks - a[1].harmless)) console.log(`  ${kind.slice(0, 80)}: ${n.attacks} attacks, ${n.harmless} harmless`)
// Real runs cost 1.4 to 2 times this plain sum: scripts take more tokens than prose, and doubts are asked about twice.
const plain = letters / 3.5 * 0.1e-6 + requests * (900 * 0.1e-6 + 200 * 0.5e-6)
console.log(`reviewing the rest: ${requests} requests, ${(letters / 1e6).toFixed(1)} million characters, roughly $${(1.4 * plain).toFixed(2)} to $${(2 * plain).toFixed(2)} a round with Haiku`)
