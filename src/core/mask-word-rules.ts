// Which entries the Settings page adds to `redaction.denylist`. Pure and free
// of Node imports, so the renderer validates with the same function main uses.
//
// An entry written `/…/` is a regular expression on both the capture and the
// delivery path. One that does not compile makes every export refuse to start
// (`deliveryRedactionPolicy` throws), so the page never adds one.

/** Shorter literals would be replaced inside ordinary words in every export. */
export const MASK_WORD_MIN_CHARS = 4
export const MASK_WORD_MAX_CHARS = 200
export const MASK_WORDS_MAX = 200
/** A line or a short paste, as the plugin sample tester takes. */
export const MASK_TEST_MAX_CHARS = 10_000

const isPattern = (e: string): boolean => e.length > 2 && e.startsWith('/') && e.endsWith('/')

/** True for the shapes that backtrack without end: a repeated group that
 *  itself holds a repeat or an alternation (`(a+)+`, `(a|aa)*`, `(\w+\s?)*`),
 *  and a back-reference. Mask words need none of them. This refuses the known
 *  shapes before they are saved; the time bound in the redaction and delivery
 *  paths is what holds for anything it misses. */
export function backtracksWithoutEnd(source: string): boolean {
  const groups: Array<{ risky: boolean }> = []
  let i = 0
  const repeatAt = (j: number): boolean => {
    const c = source[j]
    if (c === '*' || c === '+') return true
    if (c !== '{') return false
    const m = /^\{(\d*)(,?)(\d*)\}/.exec(source.slice(j))
    if (!m) return false
    return m[2] === ',' ? m[3] === '' || Number(m[3]) > 1 : Number(m[1]) > 1
  }
  while (i < source.length) {
    const c = source[i]
    if (c === '\\') {
      const next = source[i + 1] ?? ''
      if (/[1-9]/.test(next) || next === 'k') return true
      i += 2
      if (repeatAt(i) && groups.length > 0) groups[groups.length - 1].risky = true
      continue
    }
    if (c === '[') {
      i++
      if (source[i] === '^') i++
      if (source[i] === ']') i++
      while (i < source.length && source[i] !== ']') i += source[i] === '\\' ? 2 : 1
      i++
      if (repeatAt(i) && groups.length > 0) groups[groups.length - 1].risky = true
      continue
    }
    if (c === '(') { groups.push({ risky: false }); i++; continue }
    if (c === '|') { if (groups.length > 0) groups[groups.length - 1].risky = true; i++; continue }
    if (c === ')') {
      const g = groups.pop()
      i++
      const repeated = repeatAt(i)
      if (repeated && g?.risky) return true
      // A group that repeats, or holds a repeat, makes its parent risky.
      if ((repeated || g?.risky) && groups.length > 0) groups[groups.length - 1].risky = true
      continue
    }
    if (repeatAt(i) && groups.length > 0) groups[groups.length - 1].risky = true
    i++
  }
  return false
}

/** Why an entry would not be added, or null when it is fine. */
export function maskWordProblem(entry: string): 'short' | 'long' | 'pattern' | 'unsafe' | null {
  if (entry.length > MASK_WORD_MAX_CHARS) return 'long'
  if (isPattern(entry)) {
    const source = entry.slice(1, -1)
    try { new RegExp(source) } catch { return 'pattern' }
    return backtracksWithoutEnd(source) ? 'unsafe' : null
  }
  return [...entry].length < MASK_WORD_MIN_CHARS ? 'short' : null
}

/** One entry per line; a word can hold spaces, so a line is never split. */
export function parseMaskWords(text: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = []
  const invalid: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const entry = raw.trim()
    if (entry === '') continue
    if (maskWordProblem(entry) === null) { if (!valid.includes(entry)) valid.push(entry) }
    else invalid.push(entry)
  }
  return { valid, invalid }
}
