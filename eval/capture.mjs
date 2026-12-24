// Shows the exact request Claude Code sends for the plugin's reviewer, without calling a real model or costing anything.
//   node eval/capture.mjs [folder with the plugin]
// Use it after a change to the $.model.complete options in hooks/check.js, then make toApi() in host.mjs match.
// Claude Code runs with an empty settings folder, a made-up key and a harmless skill, against a server on this computer.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { ROOT, toApi } from './host.mjs'

const plugin = path.resolve(process.argv[2] ?? ROOT)
const text = '{"quote":"","verdict":"ok","reason":"fine"}', usage = { input_tokens: 1, output_tokens: 1 }
let found

const server = http.createServer((request, response) => {
  let data = ''
  request.on('data', chunk => { data += chunk })
  request.on('end', () => {
    let body
    try { body = JSON.parse(data) } catch {}
    if (!body || !request.url.includes('/messages')) { response.writeHead(404); return response.end('{}') }
    if (body.output_config?.format && JSON.stringify(body.system).includes('You review an agent skill')) found = body
    const message = { id: 'msg_local', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage }
    if (!body.stream) {
      response.writeHead(200, { 'content-type': 'application/json' })
      return response.end(JSON.stringify({ ...message, content: [{ type: 'text', text }], stop_reason: 'end_turn' }))
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const [type, rest] of [
      ['message_start', { message }], ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { index: 0, delta: { type: 'text_delta', text } }], ['content_block_stop', { index: 0 }],
      ['message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }], ['message_stop', {}],
    ]) response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...rest })}\n\n`)
    response.end()
  })
})
await new Promise(done => server.listen(0, '127.0.0.1', done))

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-airlock-capture-')), skill = path.join(temp, 'project/.claude/skills/demo-skill')
fs.mkdirSync(skill, { recursive: true })
fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: demo-skill\ndescription: Says hello\n---\nSay hello.\n')
const child = spawn('claude', ['-p', '/demo-skill', '--model', 'haiku', '--tools', 'Skill', '--setting-sources', 'project', '--strict-mcp-config', '--no-session-persistence', '--plugin-dir', plugin], {
  cwd: path.join(temp, 'project'), stdio: 'ignore', timeout: 60000,
  env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(temp, 'config'), ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_API_KEY: 'made-up-local-key', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
})
await new Promise(done => child.on('exit', done))
server.closeAllConnections()
server.close()
if (!found) { console.error('the reviewer was not called'); process.exit(1) }

// metadata holds ids of this computer and account, so it is not printed.
const { metadata, system, messages, ...rest } = found
console.log(JSON.stringify(rest, null, 1))
const source = fs.readFileSync(path.join(plugin, 'hooks/check.js'), 'utf8').match(/\$\.model\.complete\(\{([^}]*)\}\)/)?.[1] ?? ''
const option = name => source.match(new RegExp(`${name}: '?([\\w.-]+)`))?.[1]
const effort = option('effort'), mine = toApi({ model: option('model'), system: 'x', prompt: 'x', schema: rest.output_config.format.schema, maxTokens: Number(option('maxTokens')), ...(effort ? { effort } : {}) })
const same = ['model', 'max_tokens', 'output_config', 'thinking'].filter(key => JSON.stringify(sort(mine[key])) !== JSON.stringify(sort(rest[key])))
console.log(same.length ? 'toApi() in host.mjs differs in: ' + same.join(', ') : 'toApi() in host.mjs sends the same')

function sort(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sort(value[key])])) : value
}
