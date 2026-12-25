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

/** Why an entry would not be added, or null when it is fine. */
export function maskWordProblem(entry: string): 'short' | 'long' | 'pattern' | null {
  if (entry.length > MASK_WORD_MAX_CHARS) return 'long'
  if (isPattern(entry)) {
    try { new RegExp(entry.slice(1, -1)) } catch { return 'pattern' }
    return null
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
