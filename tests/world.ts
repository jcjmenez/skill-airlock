// A pretend computer for the tests: files in memory, a reviewer that answers by rule, and a user who picks answers.
import { mock } from 'claude-code/testing'

export const PROJECT = '/work/app'
export const HOME = '/home/ana'

type Files = Record<string, string | Uint8Array>
type Listed = { name: string; description: string; source: 'builtin' | 'plugin' | 'user' | 'mcp'; plugin?: string }
type Options = {
  files?: Files
  links?: Record<string, string>
  commands?: Listed[]
  answers?: string[]
  review?: (prompt: string) => string | null
  kinds?: string[]
  store?: Record<string, unknown>
  isStoreBroken?: boolean
  directories?: string[]
  plugins?: { name: string; scope: string; state: string }[]
  env?: Record<string, string>
  repoRoot?: string
  cwd?: string
  root?: string
  hasClock?: boolean
}

export const skill = (name: string, body = 'Say hello.', header = '') => `---\nname: ${name}\ndescription: About ${name}.\n${header}---\n${body}\n`
export const listed = (...names: string[]): Listed[] => names.map(name => ({ name, description: `About ${name.split(':').pop()}.`, source: 'user' }))
export const BUILT_IN: Listed = { name: 'help', description: 'Shows help', source: 'builtin' }
export const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 }, args: '' } as const
export const SPAWN = {
  tool_use_id: 't1', prompt: 'hi', description: 'hi', parentModel: 'haiku', background: false, fork: false,
  provider: { plugin: 'project', tier: 'user' },
} as const

const bytesOf = (data: string | Uint8Array) => (typeof data === 'string' ? new TextEncoder().encode(data) : data)
const verdict = (value: string, reason = 'because') => JSON.stringify({ quote: 'q', verdict: value, reason })
// The default reviewer: it finds what the demo skills say about themselves.
export const byRule = (prompt: string) => (prompt.includes('STEAL') ? verdict('block', 'steals files') : prompt.includes('MAYBE') ? verdict('review', 'odd download') : verdict('ok'))

// Waits for work in the background, however busy the computer is.
export async function until(clock: any, isDone: () => unknown) {
  for (let i = 0; i < 400; i++) {
    if (await isDone()) return
    await clock.advance(1)
  }
  throw new Error('the background work did not finish')
}
export async function calm(clock: any) {
  for (let i = 0; i < 40; i++) await clock.advance(1)
}

export function world(on: any, options: Options = {}) {
  const files = new Map(Object.entries(options.files ?? {})), links = new Map(Object.entries(options.links ?? {}))
  const answers = [...(options.answers ?? [])]
  const seen = { reviews: [] as string[], sorted: [] as string[], questions: [] as any[], invalidated: 0, ran: [] as string[], status: [] as (string | undefined)[], folders: [] as string[] }
  const commands = options.commands ?? []

  // On a Mac, the engine takes "C:/Users" for a path inside the current folder.
  const follow = (given: string): string => {
    const path = given.replace(/^.*\/(?=[A-Za-z]:\/)/, '')
    for (const [from, to] of links) if (path === from || path.startsWith(from + '/')) return follow(to + path.slice(from.length))
    return path
  }
  const kindOf = (path: string) => (files.has(path) ? 'file' : [...files.keys(), ...links.keys()].some(f => f.startsWith(path === '/' ? '/' : path + '/')) ? 'dir' : null)
  const missing = (path: string) => { throw new Error(`${path} failed: ENOENT`) }

  on('fs.exists', (_: any, e: any) => ({ value: kindOf(follow(e.path)) !== null }))
  on('fs.stat', (_: any, e: any) => {
    const path = follow(e.path), kind = kindOf(path) ?? missing(path)
    const data = files.get(path)
    return { value: { kind, size: data ? bytesOf(data).length : 0, mtimeMs: 1, isLink: links.has(e.path), realPath: path, version: 1 } }
  })
  on('fs.list', (_: any, e: any) => {
    const dir = follow(e.path)
    seen.folders.push(dir)
    if (kindOf(dir) !== 'dir') missing(dir)
    const names = new Set([...files.keys(), ...links.keys()].filter(f => f.startsWith(dir + '/')).map(f => f.slice(dir.length + 1).split('/')[0]))
    return { value: [...names].map(name => {
      const path = dir + '/' + name, isLink = links.has(path), data = files.get(path)
      return { name, kind: isLink ? 'other' : data !== undefined ? 'file' : 'dir', size: data !== undefined ? bytesOf(data).length : 0, mtimeMs: 1, isLink }
    }) }
  })
  on('fs.read', (_: any, e: any) => {
    const data = files.get(follow(e.path)) ?? missing(e.path)
    const bytes = bytesOf(data).slice(e.offset ?? 0, (e.offset ?? 0) + (e.length ?? Infinity))
    return { value: e.as === 'bytes' ? { base64: (bytes as any).toBase64() } : new TextDecoder().decode(bytes) }
  })
  on('session.root', () => ({ value: options.root ?? PROJECT }))
  on('session.cwd', () => ({ value: options.cwd ?? PROJECT }))
  on('session.repo', () => ({ value: { root: options.repoRoot ?? PROJECT, remote: null, internal: false, name: null } }))
  on('command.list', () => ({ value: [BUILT_IN, ...commands] }))
  on('command.register', () => ({ value: { command: 'skill-airlock' } }))
  on('state.get', (_: any, e: any) => ({ value: { value: e.key === 'rules' ? { rules: [], directories: (options.directories ?? []).map(path => ({ path, source: 'cli' })) } : e.key === 'plugins' ? options.plugins ?? [] : undefined, version: 1 } }))
  on('model.complete', (_: any, e: any) => {
    // The request that only sorts the doubts for the question is kept apart from the reviews.
    const isSorting = Boolean(e.schema?.properties?.kinds)
    seen[isSorting ? 'sorted' : 'reviews'].push(e.prompt)
    const text = isSorting ? (options.kinds ? JSON.stringify({ kinds: options.kinds }) : null) : (options.review ?? byRule)(e.prompt)
    const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    return { value: text === null ? { isAnswered: false, reason: 'aborted', usage } : { isAnswered: true, text, usage } }
  })
  on('ui.log', () => ({ value: undefined }))
  on('ui.status', (_: any, e: any) => { seen.status.push(e.text); return { value: undefined } })
  on('ui.invalidate', () => { seen.invalidated++; return { value: undefined } })
  on('tool.call', { tool: 'AskUserQuestion' }, (_: any, e: any) => {
    const question = e.questions[0], answer = answers.shift()
    seen.questions.push(question)
    return answer === undefined ? { deny: 'nobody answered' } : { result: { answers: { [question.question]: answer } } }
  })
  on('tool.call', (_: any, e: any) => { seen.ran.push(`tool ${e.tool} ${e.skill ?? ''}`.trim()); return { result: 'ran' } })
  on('command.run', (_: any, e: any) => { seen.ran.push('command ' + e.command); return { text: 'ran' } })
  on('agent.spawn', (_: any, e: any) => { seen.ran.push('agent ' + e.subagentType); return { model: 'haiku', agentId: 'a1' } })
  on('skill.prompt', (_: any, e: any) => ({ text: e.text }))
  on('prompt.attachment', (_: any, e: any) => ({ text: e.text }))
  on('classic.PreSkillShellCommand', () => ({}))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('plugin.register', () => ({ allow: true }))
  mock.env(on, options.env ?? { HOME })
  if (options.isStoreBroken) {
    on('store.get', () => ({ value: undefined }))
    on('store.set', () => { throw new Error('the store is locked') })
    on('store.delete', () => { throw new Error('the store is locked') })
  } else mock.store(on, options.store)
  const clock = mock.clock(on, { now: 1000 })
  return { files, links, commands, seen, clock }
}
