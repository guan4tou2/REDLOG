import { describe, expect, it } from 'vitest'
import { maskWordProblem, parseMaskWords, MASK_TEST_MAX_CHARS } from '../src/core/mask-word-rules'
import { testMaskWords } from '../src/core/mask-words'
import { deliveryRedactionPolicy } from '../src/core/delivery/redact'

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
