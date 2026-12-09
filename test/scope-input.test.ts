import { describe, expect, it } from 'vitest'
import { isHostPortEntry, parseScopeInput } from '../src/renderer/src/lib/scopeInput'
import { matchPattern } from '../src/core/scope-evaluator'

// Spec 037: the create card takes a pasted scope. The parser decides what
// reaches `scope.targets`; anything the canonical evaluator could never match
// is reported back instead of being saved as a silent no-op.

describe('parseScopeInput', () => {
  it('splits on newlines, commas and whitespace, trimming empties', () => {
    const r = parseScopeInput('10.10.11.0/24, *.corp.local\n\n  dc01.corp.local\t10.0.0.5 ,,\r\n')
    expect(r.valid).toEqual(['10.10.11.0/24', '*.corp.local', 'dc01.corp.local', '10.0.0.5'])
    expect(r.invalid).toEqual([])
  })

  it('drops duplicates, case-insensitively, keeping the first spelling', () => {
    const r = parseScopeInput('Corp.Local\ncorp.local, 10.0.0.1 10.0.0.1\n10.0.0.0/8\n10.0.0.0/8')
    expect(r.valid).toEqual(['Corp.Local', '10.0.0.1', '10.0.0.0/8'])
  })

  it('reports entries the evaluator can never match as invalid, once each', () => {
    const r = parseScopeInput('10.0.0.0/33 999.1.1.1 http://x.com *. host:8080 a$b 10.0.0.0/abc 10.0.0.0/33 fe80::zz')
    expect(r.valid).toEqual([])
    expect(r.invalid).toEqual(['10.0.0.0/33', '999.1.1.1', 'http://x.com', '*.', 'host:8080', 'a$b', '10.0.0.0/abc', 'fe80::zz'])
  })

  it('accepts IPv6 addresses and CIDRs', () => {
    const r = parseScopeInput('2001:db8::/32\nfe80::1\n::1')
    expect(r.valid).toEqual(['2001:db8::/32', 'fe80::1', '::1'])
    expect(r.invalid).toEqual([])
  })

  it('accepts wildcard hosts and they match through the canonical evaluator', () => {
    const r = parseScopeInput('*.corp.local')
    expect(r.valid).toEqual(['*.corp.local'])
    expect(matchPattern('dc01.corp.local', r.valid[0])).toBe(true)
  })

  it('returns nothing for empty input', () => {
    expect(parseScopeInput('  \n , ')).toEqual({ valid: [], invalid: [], prose: [] })
  })
  describe('prose lines', () => {
    it('keeps dot-less host names and two-word lines as hosts', () => {
      expect(parseScopeInput('dc01').valid).toEqual(['dc01'])
      expect(parseScopeInput('fileserver').valid).toEqual(['fileserver'])
      const two = parseScopeInput('alpha beta')
      expect(two.valid).toEqual(['alpha', 'beta'])
      expect(two.prose).toEqual([])
      expect(parseScopeInput('10.0.0.0/8, web01 dc01').valid).toEqual(['10.0.0.0/8', 'web01', 'dc01'])
    })

    it('contributes nothing from a sentence, even the CIDR and host inside it', () => {
      const line = 'Targets from the client: 10.0.0.0/8 and web01'
      expect(parseScopeInput(line)).toEqual({ valid: [], invalid: [], prose: [line] })
    })

    it('treats three plain words on one line as prose', () => {
      expect(parseScopeInput('alpha beta gamma')).toEqual({ valid: [], invalid: [], prose: ['alpha beta gamma'] })
    })

    it('ignores one trailing : . ; ! or ? when counting words', () => {
      expect(parseScopeInput('one two three.').prose).toEqual(['one two three.'])
      expect(parseScopeInput('one, two; three?').prose).toEqual(['one, two; three?'])
      expect(parseScopeInput('hello there you!').prose).toEqual(['hello there you!'])
      // two trailing marks: the token is no longer purely alphabetic
      expect(parseScopeInput('one two three..').prose).toEqual([])
    })

    it('returns a prose line between two good lines verbatim and keeps the order of valid', () => {
      const r = parseScopeInput('10.0.0.0/8\nPlease scan these hosts today\nweb01')
      expect(r.valid).toEqual(['10.0.0.0/8', 'web01'])
      expect(r.prose).toEqual(['Please scan these hosts today'])
    })

    it('splits lines on CRLF and returns the prose without the carriage return', () => {
      const r = parseScopeInput('10.0.0.0/8\nTargets from the client\nweb01\n')
      expect(r.valid).toEqual(['10.0.0.0/8', 'web01'])
      expect(r.prose).toEqual(['Targets from the client'])
    })

    it('counts single letters as words', () => {
      expect(parseScopeInput('a b c').prose).toEqual(['a b c'])
    })

    it('does not treat hyphenated, dotted, numbered or underscored tokens as words', () => {
      const r = parseScopeInput('web-01 db-02 app-03')
      expect(r.valid).toEqual(['web-01', 'db-02', 'app-03'])
      expect(r.prose).toEqual([])
      expect(parseScopeInput('a.b c.d e.f').prose).toEqual([])
      expect(parseScopeInput('web01 dc01 fileserver').prose).toEqual([])
      expect(parseScopeInput('one_a two_b three_c').prose).toEqual([])
    })

    it('treats capitals the same way', () => {
      expect(parseScopeInput('HOST ONE TWO').prose).toEqual(['HOST ONE TWO'])
    })

    it('reports an empty paste as empty', () => {
      expect(parseScopeInput('')).toEqual({ valid: [], invalid: [], prose: [] })
    })

    it('does not let a prose line take part in de-duplication', () => {
      const r = parseScopeInput('web01\nsee the web01 and dc01\nweb01 dc01')
      expect(r.valid).toEqual(['web01', 'dc01'])
    })
  })
})

describe('isHostPortEntry', () => {
  it.each(['10.0.0.5:8443', 'web01:443', '!db.corp.example:5432', '[::1]:8443'])('%s names a port', (entry) => {
    expect(isHostPortEntry(entry)).toBe(true)
  })

  it.each(['::1', 'fe80::1', '10.0.0.0/24', 'web01', '*.corp.example', 'a:b'])('%s does not', (entry) => {
    expect(isHostPortEntry(entry)).toBe(false)
  })
})
