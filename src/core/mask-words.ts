import { DEFAULT_RULES, maskText, scanWrite, getRules } from './redaction'
import { DenyPatternTimeout, deliveryRedactionPolicy, redactForDelivery, type RedactionRuleId } from './delivery/redact'
import { MASK_TEST_MAX_CHARS, MASK_WORDS_MAX, maskWordProblem } from './mask-word-rules'

// The operator's own mask words: `redaction.denylist` in config.yaml, which
// had no page in Settings. Two things read that list, and they do not match
// the same way, so the test box shows both:
//
//   - capture (the operator's view): an entry masks a whole TOKEN, a run of
//     16 or more of [A-Za-z0-9_-./+=], that contains it. A word between
//     spaces is not a token, so `acme` alone is not masked in the view.
//   - delivery (export, the API's file mask): an entry is replaced wherever
//     it occurs, as `[REDACTED:denylist]`.
//
// Which entries are accepted is in mask-word-rules.ts.

export interface MaskWordsTestResult {
  /** The sample as the capture view shows it: masked spans become •. */
  view: string
  viewSpans: number
  /** The sample as an export writes it, or null when a pattern ran out of
   *  time: an export would stop there too. */
  delivery: string | null
  /** Entries of the list the box left out: ones the page refuses (a saved
   *  short word, a pattern of an unsafe shape) and ones past the 200th.
   *  Exports still apply what a saved list holds. */
  skipped: number
  /** Patterns that ran out of time on this sample in the capture view. */
  viewStopped: string[]
  /** The delivery rules that replaced something, in rule order. */
  deliveryRules: RedactionRuleId[]
  truncated: boolean
}

/** A dry run of `words` on `text`. Pure: nothing is stored or sent, and the
 *  saved list is not read, so the box tests what is on the page. The rest of
 *  the capture rules (entropy, minimum length) are the saved ones. */
export function testMaskWords(text: string, words: readonly unknown[]): MaskWordsTestResult {
  const truncated = text.length > MASK_TEST_MAX_CHARS
  const sample = truncated ? text.slice(0, MASK_TEST_MAX_CHARS) : text
  const strings = words.filter((w): w is string => typeof w === 'string').slice(0, MASK_WORDS_MAX)
  const denylist = strings.filter((w) => maskWordProblem(w) === null)
  const base = getRules()
  // Its own stopped set: a slow pattern tried here must not stop live capture.
  const stopped = new Set<string>()
  const spans = scanWrite(sample, {
    ...DEFAULT_RULES,
    entropyThreshold: base.entropyThreshold,
    minLength: base.minLength,
    denylist
  }, stopped)
  const policy = deliveryRedactionPolicy({ denylist, lootValues: [] })
  let out: ReturnType<typeof redactForDelivery> | null = null
  try { out = redactForDelivery({ agentType: 'manual', data: { sample } }, policy) }
  catch (e) { if (!(e instanceof DenyPatternTimeout)) throw e }
  const delivered = out ? out.data.sample : null
  const rules = new Set(out?.hits.map((h) => h.rule) ?? [])
  return {
    view: maskText(sample, spans),
    viewSpans: spans.length,
    skipped: words.length - denylist.length,
    viewStopped: denylist.filter((w) => stopped.has(w)),
    delivery: out === null ? null : typeof delivered === 'string' ? delivered : sample,
    deliveryRules: [...rules],
    truncated
  }
}
