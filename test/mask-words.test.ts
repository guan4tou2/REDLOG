import { afterEach, describe, expect, it, vi } from 'vitest'
import { backtracksWithoutEnd, maskWordProblem, parseMaskWords, MASK_TEST_MAX_CHARS } from '../src/core/mask-word-rules'
import { testMaskWords } from '../src/core/mask-words'
import { DenyPatternTimeout, deliveryRedactionPolicy, redactForDelivery } from '../src/core/delivery/redact'
import { configureRedaction, redact, stoppedOperatorPatterns } from '../src/core/redaction'
import { _shutdownBoundedRegex } from '../src/core/bounded-regex'

// Synthetic values only.
describe('mask word entries', () => {
  it('takes one entry per line, trimmed, without duplicates', () => {
    expect(parseMaskWords(' acme corp \n\nacme corp\r\nbluefin')).toEqual({ valid: ['acme corp', 'bluefin'], invalid: [] })
  })

  it('refuses a short word, a long entry and a pattern that does not compile', () => {
    expect(maskWordProblem('abc')).toBe('short')
    expect(maskWordProblem('x'.repeat(201))).toBe('long')
    expect(maskWordProblem('/a(/')).toBe('pattern')
    expect(maskWordProblem('/ab/')).toBeNull()
    expect(parseMaskWords('abc\n/a(/\nacme')).toEqual({ valid: ['acme'], invalid: ['abc', '/a(/'] })
  })

  it('never adds an entry that would stop an export from starting', () => {
    for (const entry of ['/a(/', '/[/', '/(?<x>/']) {
      expect(() => deliveryRedactionPolicy({ denylist: [entry], lootValues: [] })).toThrow()
      expect(parseMaskWords(entry).valid).toEqual([])
    }
  })
})

describe('the mask word test box', () => {
  it('shows the view masking the whole token and the export replacing the word', () => {
    const r = testMaskWords('host acme-internal-db01.example and acme alone', ['acme'])
    expect(r.view).toBe(`host ${'•'.repeat('acme-internal-db01.example'.length)} and acme alone`)
    expect(r.viewSpans).toBe(1)
    expect(r.delivery).not.toContain('acme')
    expect(r.delivery).toContain('[REDACTED:denylist]')
    expect(r.deliveryRules).toContain('denylist')
  })

  it('tests the list it is given, not the saved one, and leaves out entries the page refuses', () => {
    const r = testMaskWords('acme-internal-db01.example', ['/a(/', 'abc', 42])
    expect(r.view).toBe('acme-internal-db01.example')
    expect(r.delivery).toBe('acme-internal-db01.example')
  })

  it('runs a pattern entry on both paths', () => {
    const r = testMaskWords('id=tenant-00042-zzzzzzzz', ['/tenant-\\d+/'])
    expect(r.viewSpans).toBe(1)
    expect(r.delivery).not.toContain('tenant-00042')
  })

  it('tests at most the first 10,000 characters', () => {
    const r = testMaskWords('a '.repeat(MASK_TEST_MAX_CHARS), ['acme'])
    expect(r.truncated).toBe(true)
    expect(r.view.length).toBe(MASK_TEST_MAX_CHARS)
  })
})

// `(a+)+$` on a run of `a` that ends in a character it cannot take backtracks
// exponentially. `b` is a token character, so the run reaches the pattern whole.
const POISON = 'a'.repeat(40) + 'b'

describe('a pattern that backtracks without end', () => {
  afterEach(async () => {
    configureRedaction({ denylist: [], allowlist: [] })
    await _shutdownBoundedRegex()
  })

  it('is refused before it is saved', () => {
    for (const p of ['(a+)+$', '(a*)*b', '(a|aa)+$', '(\\w+\\s?)*$', '((ab)+)+', '(a+){2,}', '(x)\\1', '(?<n>a)\\k<n>']) {
      expect(backtracksWithoutEnd(p), p).toBe(true)
      expect(maskWordProblem(`/${p}/`), p).toBe('unsafe')
    }
    for (const p of ['^HTB_[A-Z0-9]+$', 'tenant-\\d+', '(foo)-\\d+', '[a+]+', '(ab)?c+', 'a{2}b*']) {
      expect(backtracksWithoutEnd(p), p).toBe(false)
    }
  })

  it('is left out of the test box, which answers at once', () => {
    const t0 = Date.now()
    const r = testMaskWords(POISON, ['/(a+)+$/'])
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(r.view).toBe(POISON)
    expect(r.delivery).toBe(POISON)
  })

  it('from config.yaml is stopped by the time bound in the capture view', () => {
    configureRedaction({ denylist: ['/(a+)+$/', '/^CORP_[A-Z]{12}$/'] })
    const text = `${POISON} CORP_ABCDEFGHIJKL`
    const t0 = Date.now()
    const spans = redact(text).redacted.filter((r) => r.pattern === 'denylist').map((r) => text.slice(r.start, r.end))
    expect(Date.now() - t0, 'bounded').toBeLessThan(5000)
    expect(spans).toEqual(['CORP_ABCDEFGHIJKL'])
    const t1 = Date.now()
    redact(text)
    expect(Date.now() - t1, 'a stopped pattern is not run again').toBeLessThan(1000)
  }, 60_000)

  it('from config.yaml stops an export within its time bound instead of hanging it', () => {
    const policy = deliveryRedactionPolicy({ denylist: ['/(a+)+$/'], lootValues: [] })
    const t0 = Date.now()
    expect(() => redactForDelivery({ agentType: 'shell', data: { subtype: 'command_end', stdout: POISON } }, policy)).toThrow(DenyPatternTimeout)
    expect(Date.now() - t0, 'bounded').toBeLessThan(8000)
  }, 60_000)

  it('keeps an export pattern matching each run alone, anchors included', () => {
    const policy = deliveryRedactionPolicy({ denylist: ['/^CORP_[A-Z]{12}$/'], lootValues: [] })
    const out = redactForDelivery({ agentType: 'shell', data: { subtype: 'command_end', stdout: 'use CORP_ABCDEFGHIJKL and xCORP_ABCDEFGHIJKL' } }, policy)
    expect(out.data.stdout).toBe('use [REDACTED:denylist] and xCORP_ABCDEFGHIJKL')
  })

  it('in the allowlist is left out, so what it would let through stays masked', () => {
    configureRedaction({ denylist: ['aaaa'], allowlist: ['/(a+)+$/'] })
    const t0 = Date.now()
    const spans = redact(POISON).redacted.map((r) => POISON.slice(r.start, r.end))
    expect(Date.now() - t0, 'not run at all').toBeLessThan(1000)
    expect(spans).toEqual([POISON])
  })

  it('in the allowlist that passes the shape check is stopped by the time bound and fails toward masking', () => {
    // Quadratic-per-start and cubic overall: no nested repeat, so the shape
    // check lets it through, and on a long run it still overruns.
    const slow = '/^a*a*a*a*a*a*c$/'
    expect(backtracksWithoutEnd(slow.slice(1, -1))).toBe(false)
    const run = 'a'.repeat(3000) + 'b'
    configureRedaction({ denylist: ['aaaa', 'CORP_'], allowlist: [slow, '/^CORP_OK/'] })
    const text = `${run} CORP_OK_ABCDEFGHIJ CORP_NO_ABCDEFGHIJ`
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const t0 = Date.now()
    const spans = redact(text).redacted.map((r) => text.slice(r.start, r.end))
    expect(Date.now() - t0, 'bounded').toBeLessThan(5000)
    expect(warn.mock.calls.map((c) => String(c[0]))).toContain('[redaction] an allowlist pattern exceeded 250 ms and was stopped')
    expect(warn.mock.calls.flat().join(' ')).not.toContain('a*a*')
    warn.mockRestore()
    // The stopped pattern lets nothing through; the other one still does.
    expect(spans).toEqual([run, 'CORP_NO_ABCDEFGHIJ'])
  }, 60_000)

  it('in the allowlist is tested on each token alone, anchors included', () => {
    configureRedaction({ denylist: ['CORP_'], allowlist: ['/^CORP_OK/'] })
    const text = 'CORP_OK_ABCDEFGHIJ xCORP_OK_ABCDEFGHIJ'
    expect(redact(text).redacted.map((r) => text.slice(r.start, r.end))).toEqual(['xCORP_OK_ABCDEFGHIJ'])
  })

  it('tried in the test box is stopped there only, not in live capture', () => {
    const slow = '/^a*a*a*a*a*a*c$/'
    const run = 'a'.repeat(3000) + 'b'
    configureRedaction({ denylist: [slow] })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = testMaskWords(run, [slow])
    expect(r.viewStopped).toEqual([slow])
    expect(stoppedOperatorPatterns().denylist).toEqual([])
    redact(run)
    expect(stoppedOperatorPatterns().denylist).toEqual([slow])
    configureRedaction({ denylist: [slow] })
    expect(stoppedOperatorPatterns().denylist, 'a config change clears it').toEqual([])
    warn.mockRestore()
  }, 60_000)

  it('counts the saved entries the test box leaves out', () => {
    expect(testMaskWords('x', ['abc', '/(a+)+$/', 'acme']).skipped).toBe(2)
  })
})
