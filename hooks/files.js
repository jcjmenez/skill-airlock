// Reads a skill's folder and gives it a fingerprint. Nothing is skipped silently: whatever cannot be
// read in full becomes a problem, and nothing from the skill is ever run.
import { LIMITS, RULES_VERSION } from '../core/scan.js'
import { clean } from '../core/text.js'

const encoder = new TextEncoder()
const CHUNK = 4 * 1024 * 1024
const BIGGEST_HASHED = 64 * 1024 * 1024
// Files that are only counted, because the skill is over a limit. This many take under a second, each time it is checked.
const MOST_COUNTED = 10000
const MOST_COUNTED_BYTES = 256 * 1024 * 1024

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
  for (let offset = 0; offset === 0 || offset < size; offset += CHUNK) {
    hashes.push(await sha256(Uint8Array.fromBase64((await $.fs.read(path, { as: 'bytes', offset, length: CHUNK })).base64)))
  }
  return hashes.join('')
}

// entry: { file, dir } for a skill folder, { file } for a command file, { text } for text with no file.
// Over a limit, files are not read for a review, but they still count in the fingerprint.
// isComplete is false when something could not be fingerprinted, so an approval could not notice it change.
export async function readSkill($, entry) {
  const files = [], problems = [], marks = [], unread = []
  let main = 'SKILL.md', folders = 0, unreadBytes = 0, isStopped = false, isComplete = true
  const tell = problem => { if (!problems.includes(problem)) problems.push(problem) }

  const addFile = async (path, name, size, isOver) => {
    // Otherwise 300 files with an earlier name could keep the main one from the reviewer.
    if (!isOver && files.length >= LIMITS.files && name !== main) {
      tell(`more than ${LIMITS.files} files, so some were not read`)
      isOver = true
    }
    if (isOver) {
      unread.push({ path, name, size })
      unreadBytes += size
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

  const walk = async (dir, prefix, depth, isOver) => {
    // Over a limit, what cannot be opened only means that the skill cannot be allowed for good.
    const items = await $.fs.list(dir).catch(error => { if (!isOver) throw error })
    if (!items) { isComplete = false; return }
    for (const item of [...items].sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (unread.length + folders > MOST_COUNTED || unreadBytes > MOST_COUNTED_BYTES) isStopped = true
      if (isStopped) return
      const path = dir + '/' + item.name, name = prefix + item.name
      if (item.isLink) {
        if (!isOver) problems.push('contains a link to another place: ' + clean(name, 80))
        const target = await $.fs.stat(path, { resolve: true }).catch(() => null)
        marks.push(`link ${name} ${target?.realPath} ${target?.size} ${target?.mtimeMs}`)
        if (target?.kind !== 'file') isComplete = false
      } else if (item.kind === 'dir') {
        folders++
        const problem = isOver ? null
          : item.name === 'node_modules' ? 'contains a node_modules folder, which was not read'
            : folders > LIMITS.folders ? `more than ${LIMITS.folders} folders, so some were not read`
              : depth >= LIMITS.depth ? `folders nested over ${LIMITS.depth} deep, which were not read` : null
        if (problem) tell(problem)
        await walk(path, name + '/', depth + 1, isOver || problem !== null)
      } else if (item.kind === 'file') await addFile(path, name, item.size, isOver)
      else {
        if (!isOver) problems.push('not a normal file: ' + clean(name, 80))
        isComplete = false
      }
    }
  }

  // Several at once, or a skill with thousands of files would take seconds.
  const countUnread = async () => {
    const hashes = [], queue = unread.entries()
    const worker = async () => { for (const [i, { path, size }] of queue) hashes[i] = await hashBigFile($, path, size).catch(() => null) }
    await Promise.all(Array.from({ length: 8 }, worker))
    if (hashes.includes(null)) isComplete = false
    unread.forEach(({ name, size }, i) => marks.push(`unread ${size} ${hashes[i]} ${name}`))
  }

  if (entry.text !== undefined) {
    const bytes = encoder.encode(entry.text)
    files.push({ name: main, bytes, hash: await sha256(bytes) })
  } else if (entry.dir) {
    await walk(entry.dir, '', 0, false)
    // Then something stays unwatched anyway, so the rest is not worth the time.
    if (isStopped) isComplete = false
    else await countUnread()
  } else {
    main = entry.file.slice(entry.file.lastIndexOf('/') + 1)
    await addFile(entry.file, main, (await $.fs.stat(entry.file)).size, false)
  }

  const kind = entry.isPluginRoot ? 'plugin' : 'skill'
  const lines = [`skill-airlock rules ${RULES_VERSION} ${kind}`, ...files.map(f => JSON.stringify([f.name, f.hash])), ...marks.map(m => JSON.stringify(m)), ...problems]
  return { files, problems, main, isComplete, print: await sha256(lines.join('\n')) }
}
