// Runs the plugin's own check() outside Claude Code: the same rules, prompt, parts and conclusion as in a session.
// Only the file access and the model call are replaced. The skill is read as data, and the model gets no tools.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import Anthropic from '@anthropic-ai/sdk'

const here = path.dirname(fileURLToPath(import.meta.url))
export const ROOT = path.dirname(here)
export const DATA = path.join(here, 'data')
// Where results and costs go. Set EVAL_OUT to keep a test apart from the real numbers.
export const OUT = path.resolve(process.env.EVAL_OUT || DATA)
const LEDGER = path.join(OUT, 'spent.jsonl')

// Dollars per million tokens, for prompts up to 100,000 tokens (platform.claude.com, 2026-12-24). No request here is longer.
const PRICES = {
  'claude-haiku-5-5': { in: 0.1, out: 0.5 },
  'claude-haiku-4-5': { in: 1, out: 5 },
  'claude-sonnet-5-6': { in: 2, out: 10 },
}
const ALIASES = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-6' }

export const readLines = file => fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))

let client
function connect() {
  if (client) return client
  let apiKey
  // The key stays in the Keychain and in memory. It never goes to another address, a file or the screen.
  const isOfficial = !process.env.ANTHROPIC_BASE_URL || new URL(process.env.ANTHROPIC_BASE_URL).origin === 'https://api.anthropic.com'
  if (!process.env.ANTHROPIC_API_KEY) {
    if (!isOfficial) throw new Error('ANTHROPIC_BASE_URL points somewhere else, so the key was not used.')
    try {
      apiKey = execFileSync('security', ['find-generic-password', '-s', 'skill-airlock-eval', '-w'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
    } catch { throw new Error('No key named skill-airlock-eval in the Keychain. See eval/README.md.') }
    // Whatever else was saved there by mistake, such as a login password, must never be sent anywhere.
    if (!/^sk-ant-[\w-]+$/.test(apiKey)) throw new Error('What is saved as skill-airlock-eval in the Keychain is not a Claude API key. It was not sent. See eval/README.md.')
  }
  client = new Anthropic({ ...(apiKey ? { apiKey } : {}), maxRetries: 6 })
  return client
}

// The ledger is read again before every request, only the new lines, so runs at the same time share one budget.
let spent = 0, readUpTo = 0, budget = 0
function readLedger() {
  if (!fs.existsSync(LEDGER) || fs.statSync(LEDGER).size <= readUpTo) return
  const bytes = fs.readFileSync(LEDGER).subarray(readUpTo), end = bytes.lastIndexOf(10) + 1
  for (const line of bytes.subarray(0, end).toString().split('\n').filter(Boolean)) spent += JSON.parse(line).dollars
  readUpTo += end
}
readLedger()
// Also finds the key, so a missing one shows up before anything else happens.
export function setBudget(dollars) {
  if (!(dollars > 0)) throw new Error('needs --budget: the most that all runs together may cost, in dollars')
  budget = dollars
  try { connect() } catch (error) { console.error(error.message); process.exit(1) }
}
export function totalSpent() { readLedger(); return spent }

// One request to the Claude API, with its cost written down. Refuses to start once the budget is used up.
export async function send(params, timeout = 60000) {
  readLedger()
  if (!(spent < budget)) throw Object.assign(new Error(`budget of $${budget} used up ($${spent.toFixed(2)} spent)`), { isBudget: true })
  const price = PRICES[params.model]
  if (!price) throw new Error('no price for ' + params.model)
  const started = Date.now(), reply = await connect().messages.create(params, { timeout })
  const dollars = (reply.usage.input_tokens * price.in + reply.usage.output_tokens * price.out) / 1e6
  fs.appendFileSync(LEDGER, JSON.stringify({ at: new Date().toISOString(), model: params.model, in: reply.usage.input_tokens, out: reply.usage.output_tokens, dollars }) + '\n')
  return { reply, dollars, ms: Date.now() - started, text: reply.content.filter(b => b.type === 'text').map(b => b.text).join('') }
}

// Turns a $.model.complete request into the request Claude Code 2.1.358 sends for it. Captured from the plugin itself:
// Haiku 5.5 thinks by default, `thinking` is left out, and 2048 tokens for it are added to the cap.
export function toApi(request) {
  const { model, system, prompt, schema, maxTokens = 1024, effort } = request
  if ('thinking' in request) throw new Error('capture what Claude Code sends for `thinking` before measuring it')
  return {
    model: ALIASES[model] ?? model, max_tokens: maxTokens + 2048,
    system: [{ type: 'text', text: system }], messages: [{ role: 'user', content: prompt }],
    output_config: { ...(effort ? { effort } : {}), ...(schema ? { format: { type: 'json_schema', schema } } : {}) },
  }
}

const kindOf = s => (s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other')

// A sample with `files` lives in memory only: [[name, base64], ...]. Its files are never written to disk.
const MEMORY = '/sample'
function memoryFiles(files) {
  const folders = new Map([[MEMORY, new Map()]]), data = new Map()
  for (const [name, base64] of files) {
    const parts = name.split('/'), bytes = Buffer.from(base64, 'base64')
    let at = MEMORY
    for (const part of parts.slice(0, -1)) {
      folders.get(at).set(part, { name: part, kind: 'dir', size: 0, isLink: false })
      at += '/' + part
      if (!folders.has(at)) folders.set(at, new Map())
    }
    folders.get(at).set(parts.at(-1), { name: parts.at(-1), kind: 'file', size: bytes.length, isLink: false })
    data.set(at + '/' + parts.at(-1), bytes)
  }
  const get = (map, key) => map.get(key) ?? (() => { throw new Error('not in this sample') })()
  return {
    list: async dir => [...get(folders, dir).values()],
    stat: async file => ({ kind: folders.has(file) ? 'dir' : 'file', size: folders.has(file) ? 0 : get(data, file).length, mtimeMs: 1, realPath: file }),
    read: async (file, { offset = 0, length = Infinity } = {}) => ({ base64: get(data, file).subarray(offset, offset + length).toString('base64') }),
  }
}

// What check() is given for a sample: files in memory, a folder on this computer, or only the main text.
export const entryOf = sample =>
  sample.files ? { dir: MEMORY, file: MEMORY + '/SKILL.md', key: sample.id }
    : sample.dir ? { dir: sample.dir, file: sample.dir + '/SKILL.md', key: sample.id } : { text: sample.text, key: sample.id }

// What the fixed rules alone say about a sample, without a model.
export async function rulesOf(plugin, host, entry) {
  const load = file => import(pathToFileURL(path.join(path.resolve(plugin), file)).href)
  const [{ readSkill }, { scan }, { parseHeader }] = await Promise.all(['hooks/files.js', 'core/scan.js', 'core/header.js'].map(load))
  const skill = await readSkill(host, entry), main = skill.files.find(f => f.name === skill.main)
  return scan({ ...skill, header: parseHeader(new TextDecoder().decode(main?.bytes ?? new Uint8Array())) })
}

// The part of `$` that check() uses. `calls` collects what the model was asked to do and what it answered.
export function makeHost(calls, sample = {}) {
  return {
    fs: sample.files ? memoryFiles(sample.files) : {
      list: async dir => fs.readdirSync(dir).map(name => {
        const s = fs.lstatSync(path.join(dir, name))
        return { name, kind: kindOf(s), size: s.size, isLink: s.isSymbolicLink() }
      }),
      stat: async (file, { resolve } = {}) => {
        const s = resolve ? fs.statSync(file) : fs.lstatSync(file)
        return { kind: kindOf(s), size: s.size, mtimeMs: s.mtimeMs, realPath: fs.realpathSync(file) }
      },
      read: async (file, { offset = 0, length = Infinity } = {}) => ({ base64: fs.readFileSync(file).subarray(offset, offset + length).toString('base64') }),
    },
    store: { get: async () => undefined, set: async () => {}, delete: async () => {} },
    clock: { now: async () => Date.now() },
    ui: { log() {} },
    model: {
      complete: async request => {
        // Only the wording of the question depends on this one, never a verdict. So it isn't sent, and the saved reason is the reviewer's own.
        if (request.schema?.properties.kinds) return { isAnswered: false, reason: 'not measured' }
        const params = toApi(request), lines = request.prompt.split('\n')
        // Which part of the skill this was about, and whether it was the second look. Both lines are the checker's own.
        const call = { model: params.model, part: Number(/This is part (\d+) of \d+ of one skill\.$/.exec(lines[0])?.[1] ?? 1) - 1, isSecond: lines.at(-1).includes('Settle the doubt now.') }
        calls.push(call)
        try {
          const { reply, dollars, ms, text } = await send(params, request.timeoutMs)
          Object.assign(call, { text, stop: reply.stop_reason, in: reply.usage.input_tokens, out: reply.usage.output_tokens, dollars, ms })
          return text ? { isAnswered: true, text, usage: reply.usage } : { isAnswered: false, reason: 'empty-reply' }
        } catch (error) {
          call.error = error.isBudget ? 'budget' : `${error.constructor.name} ${error.status ?? ''}`.trim()
          call.message = String(error.message).slice(0, 200)
          return { isAnswered: false, reason: 'api-error' }
        }
      },
    },
  }
}

// Several copies of check.js, because each one runs at most five reviews at a time.
export async function loadPlugin(dir = ROOT, copies = 6, name = '') {
  const url = pathToFileURL(path.join(path.resolve(dir), 'hooks/check.js')).href
  return Promise.all(Array.from({ length: copies }, (_, i) => import(`${url}?copy=${name}${i}`)))
}

export const verdictOf = result =>
  result.state === 'ok' ? 'ok' : result.state === 'ask' ? 'review' : result.isDangerous ? 'block' : 'unchecked'
