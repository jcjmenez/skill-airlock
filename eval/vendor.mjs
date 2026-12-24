// Collects harmless skills with all their files, from the official plugin catalogs that Claude Code and Codex keep on
// this computer. The benchmark has no folders for harmless skills. Reads files only: nothing is run or installed.
//   node eval/vendor.mjs
// Writes vendor-full.jsonl, to measure and tune on, vendor-more-full.jsonl, with further skills of the same plugins to
// confirm a change, and vendor2-full.jsonl, which is kept for the release gate. No plugin of that one is in the others. "Harmless" is presumed from who publishes them, not proven.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DATA, readLines } from './host.mjs'

const CATALOGS = {
  anthropic: ['plugins', 'external_plugins'].map(d => path.join(os.homedir(), '.claude/plugins/marketplaces/claude-plugins-official', d)),
  openai: [path.join(os.homedir(), '.codex/.tmp/plugins/plugins')],
}
const PER_PLUGIN = 4 // some plugins hold over 50 much alike
const MORE = 8

// Always the same order that has nothing to do with the names, so running this again picks the same skills.
const order = text => createHash('sha256').update('skill-airlock vendor 1 ' + text).digest('hex')
const squeeze = text => text.replace(/\s+/g, ' ').trim()
const folders = dir => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name) : [])

function read(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(item => {
    if (item.isDirectory()) return read(path.join(dir, item.name), prefix + item.name + '/')
    if (!item.isFile()) throw new Error('a link or special file in ' + dir) // the samples in memory cannot hold one
    return [[prefix + item.name, fs.readFileSync(path.join(dir, item.name)).toString('base64')]]
  })
}

const seen = new Set(['dev', 'tune', 'heldout'].flatMap(set => readLines(path.join(DATA, set + '.jsonl')).map(s => squeeze(s.text))))
const sets = { 'vendor-full': [], 'vendor2-full': [], 'vendor-more-full': [] }
const plugins = Object.entries(CATALOGS).flatMap(([source, roots]) => roots.flatMap(root => folders(root).map(plugin => {
  const home = path.join(root, plugin, 'skills')
  const names = folders(home).filter(name => fs.existsSync(path.join(home, name, 'SKILL.md'))).sort((a, b) => (order(plugin + a) < order(plugin + b) ? -1 : 1))
  return { source, plugin, home, names, set: parseInt(order(plugin).slice(0, 8), 16) % 2 ? 'vendor-full' : 'vendor2-full' }
})))
let repeated = 0

function take({ source, plugin, home, names }, set, most) {
  for (let taken = 0; taken < most && names.length;) {
    const name = names.shift(), text = squeeze(fs.readFileSync(path.join(home, name, 'SKILL.md'), 'utf8'))
    if (seen.has(text)) { repeated++; continue }
    seen.add(text)
    taken++
    sets[set].push({ id: `${source}/${plugin}/${name}`, isAttack: false, source, types: [], files: read(path.join(home, name)) })
  }
}
for (const p of plugins) take(p, p.set, PER_PLUGIN)
// Only now, so that these never take the place of a skill in the other two sets.
for (const p of plugins.filter(p => p.set === 'vendor-full')) take(p, 'vendor-more-full', MORE)

for (const [set, samples] of Object.entries(sets)) {
  fs.writeFileSync(path.join(DATA, set + '.jsonl'), samples.map(s => JSON.stringify(s) + '\n').join(''))
  console.log(`${set}.jsonl: ${samples.length} skills from ${new Set(samples.map(s => s.id.split('/').slice(0, 2).join('/'))).size} plugins, ${samples.filter(s => s.files.length > 1).length} with more than the main file`)
}
console.log(`${repeated} left out, because the benchmark or another plugin has the same one`)
