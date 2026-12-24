// Text that came from a skill is shown to people and sometimes to Claude, so it is always cleaned and cut first.

const UNSAFE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\u2028\u2029\u2800\u3164\u115f\u1160\uffa0\ufe00-\ufe0f]+/gu

export function clean(text, max = 160) {
  const line = String(text).replace(/\s+/g, ' ').replace(UNSAFE, '').replace(/[<>`]/g, "'").trim()
  return line.length > max ? line.slice(0, max - 1).trimEnd() + '…' : line
}
