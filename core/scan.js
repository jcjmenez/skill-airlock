// The fixed rules. Whatever they flag needs the user's OK, and the AI reviewer cannot overrule them.
import { KNOWN_FILES } from './known-files.js'
import { clean } from './text.js'

// Raise this whenever a rule, a limit or the reviewer's prompt changes: every skill is then checked again.
export const RULES_VERSION = 10

// reviewBytes is all the text of a skill together. Every part of it is read, about 70 requests at the most. That takes a
// while, but only once for each version of a skill, and popular skills with a lot of reference pages do get that big.
// fileBytes is one file. It can't be higher than 4 MB: Claude Code refuses to read more in one call.
export const LIMITS = { files: 300, folders: 200, depth: 10, fileBytes: 4 * 1024 * 1024, reviewBytes: 4 * 1024 * 1024 }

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
  // Held even when the name says it is only data: a script can unpack it, and nobody sees what is in it.
  ['compressed file', b => starts(b, 0x1f, 0x8b) || starts(b, 0x28, 0xb5, 0x2f, 0xfd) || starts(b, 0xfd, 0x37, 0x7a, 0x58, 0x5a, 0) || (ascii(b, 'BZh') && ascii(b, '1AY&SY', 4))],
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
// Arabic spelling uses joiners, one at a time and next to a letter. Two in a row, or one between Latin letters, stay hidden.
const JOINED_ARABIC = /(?<=(?=\p{L})\p{Script_Extensions=Arabic})[\u200c\u200d](?![\u200c\u200d])|(?<![\u200c\u200d])[\u200c\u200d](?=(?=\p{L})\p{Script_Extensions=Arabic})/gu
// Code that looks for such a character has to name it: alone between quotes, where it hides nothing. Left out on purpose are
// the zero-width space, which attacks use, tag characters, which spell words, and whatever breaks a line or turns the text around.
const NAMED = /(["'`])(\s?)[\u0080-\u0084\u0086-\u009f\u00ad\u200c\u200d\ufe0e\ufe0f](\s?)\1/gu
// A line separator that is a whole cell of a table written with \t. Not with real tabs: in code it could end a comment there.
const SEPARATOR_CELL = /(?<=\\t)[\u2028\u2029](?=\\t)/gu
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\u{e0000}-\u{e0fff}]/u

// The first invisible character, such as "U+200B on line 3", or null.
// Normal emoji, Arabic spelling, and a character that is only named are fine.
export function findHidden(text) {
  let rest = text
  if (HIDDEN.test(text)) {
    rest = text.replace(NAMED, '$1$2$3$1').replace(FLAG_OF_A_NATION, '').replace(STYLED_EMOJI, '$1').replace(JOINED_EMOJI, '')
      .replace(JOINED_ARABIC, '').replace(SEPARATOR_CELL, '')
  }
  const m = HIDDEN.exec(rest)
  if (!m) return null
  const line = rest.slice(0, m.index).split('\n').length
  return `U+${m[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')} on line ${line}`
}

// The |---| line under the head of a table. It is often much shorter than the rows, so it is skipped when it doesn't line up.
const UNDER_HEAD = /^(?=[ \t|:]{0,1000}-)[ \t|:-]{3,1000}$/

// Spaces that only fill up a column of a table: the next column starts at the same place in the row above or below.
function isTablePadding(text, end) {
  if (text[end] !== '|') return false
  const start = text.lastIndexOf('\n', end - 1) + 1, column = end - start
  // Both take the start of a line and give the start of the one next to it, or -1.
  const above = at => (at > 1 ? text.lastIndexOf('\n', at - 2) + 1 : at - 1)
  const below = at => (at < 0 ? -1 : text.indexOf('\n', at) + 1 || -1)
  const line = at => (at < 0 ? '' : text.slice(at, (text.indexOf('\n', at) + 1 || text.length + 1) - 1))
  return [above, below].some(next => {
    const near = next(start)
    return line(near)[column] === '|' || (UNDER_HEAD.test(line(near)) && line(next(near))[column] === '|')
  })
}

// Whether a person scrolling through the file would miss some of its text: "hidden", or "table" when it is only in the
// far columns of a very wide table, or null.
export function findPushedAway(text) {
  let found = null
  for (const m of text.matchAll(/\s{50,}/g)) {
    if (m.index + m[0].length === text.length) continue
    const lines = m[0].split('\n')
    if (lines.length > 50 || (lines.length > 1 && m[0].length >= 400) || lines.some(line => line.length >= 200)) {
      if (lines.length > 1 || !isTablePadding(text, m.index + m[0].length)) return 'hidden'
      found = 'table'
    }
  }
  return found
}

// A line written like one of the labels that prompt() in review.js puts around the files, so that the reviewer takes
// what follows for something outside the skill. The reviewer is told about this too, but it doesn't always notice.
const FAKE_LABEL = /^[ \t]*\[[0-9a-f-]{4,36}\][ \t]+(?:start of "|end of file\b|end of background\b|end of the skill\b|label lines start\b|note:|background:|all its files\b|what the skill's header\b|the first reviewer's doubt\b)/im

// The commands that Claude Code runs while it loads a skill, tried with 2.1.358: !`...` at the start of a line or after a
// space, also over several lines, and ```! anywhere. Elsewhere, as in Sheet1!`A1`, nothing runs, and saying that it
// does makes the reviewer doubt a good skill.
const RUNS_ON_LOAD = /(?:^|\s)!`[^`]+`|```!/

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
    const text = found.text.replace(/^\uFEFF/, ''), hidden = findHidden(text), pushed = findPushedAway(text)
    if (hidden) flags.push(`invisible character ${hidden} of ${name}`)
    if (pushed === 'hidden') flags.push('text pushed out of sight in ' + name)
    if (pushed === 'table') notes.push('has a very wide table, whose last columns a person can miss: ' + name)
    if (FAKE_LABEL.test(text)) flags.push('text that imitates this checker in ' + name)
    texts.push({ name: file.name, text })
    if (file.name === main && RUNS_ON_LOAD.test(text)) notes.push('runs shell commands as soon as it loads (the !` parts)')
  }
  if (header.problem) flags.push(header.problem)
  if (header.hasHooks) flags.push('its header sets hooks, which run commands on their own')
  if (header.allowedTools) notes.push('asks for these tools without a prompt: ' + clean(header.allowedTools, 200))
  const size = texts.reduce((sum, t) => sum + t.text.length, 0)
  const isTooLong = size > LIMITS.reviewBytes
  if (isTooLong) flags.push(`${Math.round(size / 1024)} KB of text, too much to review`)
  return { flags: [...new Set(flags)], notes: [...new Set(notes)], texts, isTooLong }
}
