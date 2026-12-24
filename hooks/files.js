// Reads a skill's folder and gives it a fingerprint. Nothing is skipped silently: whatever cannot be
// read in full becomes a problem, and nothing from the skill is ever run.
import { LIMITS, RULES_VERSION } from '../core/scan.js'
import { clean } from '../core/text.js'

const encoder = new TextEncoder()
const CHUNK = 4 * 1024 * 1024
const BIGGEST_HASHED = 64 * 1024 * 1024

export const slash = path => path.replace(/\\/g, '/').replace(/(.)\/+$/, '$1')

export async function sha256(data) {
  const digest = await crypto.subtle.digest('SHA-256', typeof data === 'string' ? encoder.encode(data) : data)
  return new Uint8Array(digest).toHex?.() ?? [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

async function readBytes($, path) {
  return Uint8Array.fromBase64((await $.fs.read(path, { as: 'bytes' })).base64)
}

// A file too big to review still counts in the fingerprint, so an approval ends when it changes.
async function hashBigFile($, path, size) {
  if (size > BIGGEST_HASHED) return null
  const hashes = []
  for (let offset = 0; offset < size; offset += CHUNK) {
    hashes.push(await sha256(Uint8Array.fromBase64((await $.fs.read(path, { as: 'bytes', offset, length: CHUNK })).base64)))
  }
  return hashes.join('')
}

// entry: { file, dir } for a skill folder, { file } for a command file, { text } for text with no file.
// isComplete is false when something could not be fingerprinted, so an approval could not notice it change.
export async function readSkill($, entry) {
  const files = [], problems = [], marks = []
  let folders = 0, isStopped = false, isComplete = true

  const addFile = async (path, name, size) => {
    if (files.length >= LIMITS.files) {
      problems.push(`more than ${LIMITS.files} files`)
      isStopped = true
      isComplete = false
      return
    }
    if (size > LIMITS.fileBytes) {
      problems.push('file too large to check: ' + clean(name, 80))
      const hash = await hashBigFile($, path, size)
      if (!hash) isComplete = false
      marks.push(`big ${name} ${size} ${hash}`)
      return
    }
    const bytes = await readBytes($, path)
    files.push({ name, bytes, hash: await sha256(bytes) })
  }

  const walk = async (dir, prefix, depth) => {
    const items = await $.fs.list(dir)
    for (const item of [...items].sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (isStopped) return
      const path = dir + '/' + item.name, name = prefix + item.name
      if (item.isLink) {
        problems.push('contains a link to another place: ' + clean(name, 80))
        const target = await $.fs.stat(path, { resolve: true }).catch(() => null)
        marks.push(`link ${name} ${target?.realPath} ${target?.size} ${target?.mtimeMs}`)
        if (target?.kind !== 'file') isComplete = false
      } else if (item.kind === 'dir') {
        folders++
        if (folders > LIMITS.folders || depth >= LIMITS.depth || item.name === 'node_modules') {
          isComplete = false
          if (folders > LIMITS.folders) isStopped = true
          problems.push(item.name === 'node_modules' ? 'contains a node_modules folder' : folders > LIMITS.folders ? `more than ${LIMITS.folders} folders` : `folders nested over ${LIMITS.depth} deep`)
          continue
        }
        await walk(path, name + '/', depth + 1)
      } else if (item.kind === 'file') await addFile(path, name, item.size)
      else {
        problems.push('not a normal file: ' + clean(name, 80))
        isComplete = false
      }
    }
  }

  let main = 'SKILL.md'
  if (entry.text !== undefined) {
    const bytes = encoder.encode(entry.text)
    files.push({ name: main, bytes, hash: await sha256(bytes) })
  } else if (entry.dir) await walk(entry.dir, '', 0)
  else {
    main = entry.file.slice(entry.file.lastIndexOf('/') + 1)
    await addFile(entry.file, main, (await $.fs.stat(entry.file)).size)
  }

  const kind = entry.isPluginRoot ? 'plugin' : 'skill'
  const lines = [`skill-airlock rules ${RULES_VERSION} ${kind}`, ...files.map(f => JSON.stringify([f.name, f.hash])), ...marks.map(m => JSON.stringify(m)), ...problems]
  return { files, problems, main, isComplete, print: await sha256(lines.join('\n')) }
}
