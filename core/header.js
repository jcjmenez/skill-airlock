// Reads the few fields we need from the header of a SKILL.md, command or agent file.
// It is stricter than Claude Code on purpose: anything it cannot follow is a problem, never a guess.

const KEY = /^(?:"([^"\\]+)"|'([^']+)'|([A-Za-z0-9_][\w.-]*))[ \t]*:(?:[ \t]+(.*)|)$/
const BLOCK = /^[|>][-+0-9]*[ \t]*(?:#.*)?$/

// One value on one line, without its quotes or trailing comment. Null when it uses YAML we do not read.
function scalar(raw) {
  const text = raw.trim()
  if (text.startsWith('"')) {
    const m = /^("(?:[^"\\]|\\.)*")[ \t]*(?:#.*)?$/.exec(text)
    if (!m) return null
    try { return JSON.parse(m[1]) } catch { return null }
  }
  if (text.startsWith("'")) {
    const m = /^'((?:[^']|'')*)'[ \t]*(?:#.*)?$/.exec(text)
    return m ? m[1].replace(/''/g, "'") : null
  }
  if (/^[&*!%@`|>{[]/.test(text)) return null
  return text.replace(/(?:^|[ \t]+)#.*$/, '').trim()
}

// "[a, b]", "- a" lines, or "a, b". Null when any item cannot be read.
function list(lines) {
  const text = lines.join('\n').trim()
  if (!text) return []
  let items
  if (/^-(?:[ \t]|$)/.test(text)) {
    items = lines.filter(line => line.trim() && !/^[ \t]*#/.test(line))
    if (!items.every(line => /^-[ \t]+\S/.test(line.trim()))) return null
    items = items.map(line => line.trim().slice(1))
  } else if (text.startsWith('[')) {
    const m = /^\[([^[\]]*)\][ \t]*(?:#.*)?$/.exec(text)
    if (!m) return null
    items = m[1].split(',').filter(item => item.trim())
  } else items = text.split(/[,\n]/).filter(item => item.trim())
  const values = items.map(scalar)
  return values.includes(null) ? null : values.filter(Boolean)
}

export function parseHeader(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)
  const none = { exists: false, name: '', agent: '', context: '', allowedTools: '', skills: [], hasHooks: false, raw: '', problem: '' }
  if (!/^---[ \t]*$/.test(lines[0])) return none
  const end = lines.findIndex((line, i) => i > 0 && /^---[ \t]*$/.test(line))
  const raw = lines.slice(1, end < 0 ? undefined : end)
  // The skill is held in this case. These are best guesses, so it can still be found by its name.
  const guess = key => (raw.map(line => new RegExp(`^${key}:[ \\t]*["']?([^"'#]+?)["']?[ \\t]*$`).exec(line)).find(Boolean) ?? [])[1] ?? ''
  const bad = problem => ({
    ...none, exists: true, problem, raw: raw.join('\n'), hasHooks: /hooks/.test(raw.join('\n')),
    name: guess('name'), agent: guess('agent'), context: guess('context'),
  })
  if (end < 0) return bad('its header is never closed')

  const keys = new Map()
  let current = null, inBlock = false
  for (const line of raw) {
    const isIndented = /^[ \t]/.test(line)
    if (inBlock && (isIndented || !line.trim())) { current.push(line); continue }
    if (!line.trim() || /^[ \t]*#/.test(line)) continue
    const continues = isIndented || (/^-(?:[ \t]|$)/.test(line) && current && !current[0].trim()) || /^[\]}][ \t]*$/.test(line)
    if (continues) {
      if (!current) return bad('its header cannot be read')
      current.push(line)
      continue
    }
    const m = KEY.exec(line)
    if (!m) return bad('its header cannot be read')
    const key = m[1] ?? m[2] ?? m[3]
    if (keys.has(key)) return bad(`its header sets "${key.slice(0, 30)}" twice`)
    current = [m[4] ?? '']
    inBlock = BLOCK.test(current[0])
    keys.set(key, current)
  }

  // A field that decides what gets checked must be plain. Anything clever in it is a problem.
  const plain = key => {
    const value = keys.get(key)
    if (!value) return ''
    if (value.slice(1).some(line => line.trim())) return null
    return scalar(value[0])
  }
  const name = plain('name'), agent = plain('agent'), context = plain('context'), skills = list(keys.get('skills') ?? [])
  if (name === null || agent === null || context === null || skills === null) return bad('its header cannot be read')
  const allowedTools = (keys.get('allowed-tools') ?? []).join(' ').trim()
  return { exists: true, name, agent, context, allowedTools, skills, hasHooks: keys.has('hooks'), raw: raw.join('\n'), problem: '' }
}
