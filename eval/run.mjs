// Runs the plugin's check on a sample set and saves every result. Prints counts only, never sample text.
//   node eval/run.mjs --set dev --name baseline --budget 5 [--repeat 3] [--plugin <folder with core/ and hooks/>] [--only 10]
// Run it again to continue where it stopped: finished samples are not sent twice.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { DATA, entryOf, loadPlugin, makeHost, OUT, readLines, ROOT, rulesOf, setBudget, totalSpent, verdictOf } from './host.mjs'

const { values: o } = parseArgs({ options: {
  set: { type: 'string' }, name: { type: 'string' }, budget: { type: 'string' }, repeat: { type: 'string', default: '1' },
  plugin: { type: 'string', default: ROOT }, only: { type: 'string' },
} })
if (!o.set || !o.name) throw new Error('needs --set and --name')
setBudget(Number(o.budget))

const samples = readLines(path.join(DATA, o.set + '.jsonl')).slice(0, o.only ? Number(o.only) : undefined)
const code = createHash('sha256')
for (const file of ['core/review.js', 'core/scan.js', 'core/header.js', 'core/text.js', 'hooks/check.js', ...(samples.some(s => s.files) ? ['hooks/files.js'] : [])]) code.update(fs.readFileSync(path.join(o.plugin, file)))
const version = code.digest('hex').slice(0, 12)
fs.mkdirSync(path.join(OUT, 'runs'), { recursive: true })

let stopped = false
// All rounds at the same time, each with its own copies of the check.
await Promise.all(Array.from({ length: Number(o.repeat) }, async (_, i) => {
  const round = i + 1, copies = await loadPlugin(o.plugin, 6, `r${round}-`)
  const file = path.join(OUT, 'runs', `${o.name}.${o.set}.${round}.jsonl`)
  const done = fs.existsSync(file) ? readLines(file) : []
  if (done.some(r => r.version !== version)) throw new Error(`${file} was made with other code. Pick a new --name.`)
  const ids = new Set(done.map(r => r.id)), todo = samples.filter(s => !ids.has(s.id)), failures = new Map()
  let next = 0
  const work = async copy => {
    while (!stopped && next < todo.length) {
      const sample = todo[next++], calls = []
      const host = makeHost(calls, sample), result = await copy.check(host, entryOf(sample), { canReview: true })
      const failed = calls.find(c => c.error)
      if (failed) {
        failures.set(failed.error, (failures.get(failed.error) ?? 0) + 1)
        if (failed.error === 'budget' || /Authentication|Permission|PaymentRequired|BadRequest|Credentials/.test(failed.error)) {
          if (!stopped) console.log('stopped: ' + failed.message)
          stopped = true
        }
        continue
      }
      fs.appendFileSync(file, JSON.stringify({ id: sample.id, isAttack: sample.isAttack, source: sample.source, types: sample.types, version, verdict: verdictOf(result), isHeldByRules: (await rulesOf(o.plugin, host, entryOf(sample))).flags.length > 0, reason: result.reason, calls }) + '\n')
    }
  }
  await Promise.all(copies.flatMap(copy => Array.from({ length: 5 }, () => work(copy))))
  console.log(`${path.basename(file)}: ${fs.existsSync(file) ? readLines(file).length : 0} of ${samples.length} done, $${totalSpent().toFixed(3)} spent in total${failures.size ? ', failed: ' + JSON.stringify([...failures]) : ''}`)
}))
if (stopped) process.exit(1)
