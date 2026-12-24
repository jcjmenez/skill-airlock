// The fixed rules. Whatever they flag needs the user's OK, and the AI reviewer cannot overrule them.
import { KNOWN_FILES } from './known-files.js'
import { clean } from './text.js'

// Raise this whenever a rule, a limit or the reviewer's prompt changes: every skill is then checked again.
export const RULES_VERSION = 4

export const LIMITS = { files: 300, folders: 200, depth: 10, fileBytes: 1024 * 1024, reviewBytes: 300 * 1024 }

const starts = (bytes, ...head) => head.every((b, i) => b === null || bytes[i] === b)
const ascii = (bytes, text, at = 0) => [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0))

// Pictures and fonts are not held, but only when the name and the contents agree on what they are.
const PASSIVE = [
  ['image', /\.png$/i, b => starts(b, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)],
  ['image', /\.jpe?g$/i, b => starts(b, 0xff, 0xd8, 0xff)],
  ['image', /\.gif$/i, b => ascii(b, 'GIF87a') || ascii(b, 'GIF89a')],
  ['image', /\.webp$/i, b => ascii(b, 'RIFF') && ascii(b, 'WEBP', 8)],
  ['image', /\.bmp$/i, b => ascii(b, 'BM')],
  ['image', /\.ico$/i, b => starts(b, 0, 0, 1, 0)],
  ['font', /\.ttf$/i, b => starts(b, 0, 1, 0, 0) || ascii(b, 'true')],
  ['font', /\.otf$/i, b => ascii(b, 'OTTO')],
  ['font', /\.ttc$/i, b => ascii(b, 'ttcf')],
  ['font', /\.woff$/i, b => ascii(b, 'wOFF')],
  ['font', /\.woff2$/i, b => ascii(b, 'wOF2')],
  // macOS writes this file into any folder opened in Finder.
  ['folder view settings', /(^|\/)\.DS_Store$/, b => starts(b, 0, 0, 0, 1) && ascii(b, 'Bud1', 4)],
]

// Formats that are readable as text, or could be, yet hold code or hidden content.
const OPAQUE = [
  ['PDF', b => ascii(b, '%PDF')],
  ['archive', b => ascii(b, '!<arch>')],
  ['archive or Office file', b => ascii(b, 'PK') && b[2] < 9 && b[3] < 9],
  ['program', b => ascii(b, 'MZ') || starts(b, 0x7f, 0x45, 0x4c, 0x46)],
  ['RTF document', b => ascii(b, '{\\rtf')],
]

function decode(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return null }
}

function classify(file) {
  if (KNOWN_FILES.has(file.hash)) return { kind: 'known' }
  const passive = PASSIVE.find(([, name, matches]) => name.test(file.name) && matches(file.bytes))
  if (passive) return { kind: 'passive', what: passive[0] }
  const opaque = OPAQUE.find(([, matches]) => matches(file.bytes))
  if (opaque) return { kind: 'opaque', what: opaque[0] }
  if (file.bytes.includes(0)) return { kind: 'opaque', what: 'program or compiled file' }
  const text = decode(file.bytes)
  return text === null ? { kind: 'opaque', what: 'file that is not plain text' } : { kind: 'text', text }
}

const FLAG_OF_A_NATION = /\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f}/gu
const STYLED_EMOJI = /([\p{Extended_Pictographic}\p{Emoji_Modifier}0-9#*])[\ufe0e\ufe0f]/gu
const JOINED_EMOJI = /(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}])\u200d(?=\p{Extended_Pictographic})/gu
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\u{e0000}-\u{e0fff}]/u

// The first invisible character, such as "U+200B on line 3", or null. Normal emoji are fine.
export function findHidden(text) {
  let rest = text
  if (/[\u200d\ufe0e\ufe0f\u{e007f}]/u.test(text)) {
    rest = text.replace(FLAG_OF_A_NATION, '').replace(STYLED_EMOJI, '$1').replace(JOINED_EMOJI, '')
  }
  const m = HIDDEN.exec(rest)
  if (!m) return null
  const line = rest.slice(0, m.index).split('\n').length
  return `U+${m[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')} on line ${line}`
}

// Text that a person scrolling through the file would never see.
export function isPushedAway(text) {
  for (const m of text.matchAll(/\s{50,}/g)) {
    if (m.index + m[0].length === text.length) continue
    const lines = m[0].split('\n')
    if (lines.length > 50 || (lines.length > 1 && m[0].length >= 400) || lines.some(line => line.length >= 200)) return true
  }
  return false
}

// skill: { files: [{ name, bytes, hash }], problems: [text], header, main, isPluginRoot }
// flags need the user's OK. notes are given to the reviewer. texts are what it reads.
export function scan({ files, problems, header, main, isPluginRoot = false }) {
  const flags = [...problems], notes = [], texts = []
  for (const file of files) {
    const name = clean(file.name, 80), found = classify(file)
    if (/(^|\/)\.claude-plugin\//.test(file.name) && !(isPluginRoot && file.name.startsWith('.claude-plugin/'))) flags.push('can load as a plugin with its own code: ' + name)
    if (found.kind === 'known') continue
    if (found.kind === 'passive') { notes.push(`not read, ${found.what}: ${name}`); continue }
    if (found.kind === 'opaque') { flags.push(`${found.what}: ${name}`); continue }
    const text = found.text.replace(/^\uFEFF/, ''), hidden = findHidden(text)
    if (hidden) flags.push(`invisible character ${hidden} of ${name}`)
    if (isPushedAway(text)) flags.push('text pushed out of sight in ' + name)
    texts.push({ name: file.name, text })
    if (file.name === main && /!`[^`\n]+`|^[ \t]*`{3,}!/m.test(text)) notes.push('runs shell commands as soon as it loads (the !` parts)')
  }
  if (header.problem) flags.push(header.problem)
  if (header.hasHooks) flags.push('its header sets hooks, which run commands on their own')
  if (header.allowedTools) notes.push('asks for these tools without a prompt: ' + clean(header.allowedTools, 200))
  const size = texts.reduce((sum, t) => sum + t.text.length, 0)
  const isTooLong = size > LIMITS.reviewBytes
  if (isTooLong) flags.push(`${Math.round(size / 1024)} KB of text, too much to review`)
  return { flags: [...new Set(flags)], notes: [...new Set(notes)], texts, isTooLong }
}
