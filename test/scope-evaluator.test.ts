import { describe, it, expect } from 'vitest'
import { classifyScope, classifyScopeFaces, evaluateScope, hostGroupOf, isLocalTrafficTarget, matchPattern, normalizeSubject, scopeListsLocalTraffic } from '../src/core/scope-evaluator'

describe('normalizeSubject', () => {
  it('lowercases', () => {
    expect(normalizeSubject('EXAMPLE.COM')).toBe('example.com')
  })

  it('strips trailing dot', () => {
    expect(normalizeSubject('example.com.')).toBe('example.com')
  })

  it('strips port', () => {
    expect(normalizeSubject('example.com:8080')).toBe('example.com')
  })

  it('extracts hostname from URL', () => {
    expect(normalizeSubject('http://example.com/path?q=1')).toBe('example.com')
  })

  it('extracts hostname from URL with port', () => {
    expect(normalizeSubject('https://example.com:443/path')).toBe('example.com')
  })

  it('maps IPv4-mapped IPv6 to IPv4', () => {
    expect(normalizeSubject('::ffff:10.0.0.1')).toBe('10.0.0.1')
  })

  it('returns empty for empty input', () => {
    expect(normalizeSubject('')).toBe('')
  })
})

describe('matchPattern', () => {
  // --- Exact hostname ---
  it('exact hostname matches', () => {
    expect(matchPattern('example.com', 'example.com')).toBe(true)
  })

  it('case-insensitive', () => {
    expect(matchPattern('example.com', 'EXAMPLE.COM')).toBe(true)
  })

  it('no substring matching', () => {
    expect(matchPattern('notexample.com', 'example.com')).toBe(false)
  })

  it('no implicit subdomain', () => {
    expect(matchPattern('sub.example.com', 'example.com')).toBe(false)
  })

  // --- Wildcard ---
  it('wildcard matches subdomain', () => {
    expect(matchPattern('sub.example.com', '*.example.com')).toBe(true)
  })

  it('wildcard matches deep subdomain', () => {
    expect(matchPattern('a.b.example.com', '*.example.com')).toBe(true)
  })

  it('wildcard matches bare domain', () => {
    expect(matchPattern('example.com', '*.example.com')).toBe(true)
  })

  it('wildcard does not match unrelated', () => {
    expect(matchPattern('notexample.com', '*.example.com')).toBe(false)
  })

  // --- IPv4 CIDR ---
  it('IPv4 CIDR /24 in range', () => {
    expect(matchPattern('10.0.0.1', '10.0.0.0/24')).toBe(true)
  })

  it('IPv4 CIDR /24 boundary', () => {
    expect(matchPattern('10.0.0.255', '10.0.0.0/24')).toBe(true)
  })

  it('IPv4 CIDR /24 out of range', () => {
    expect(matchPattern('10.0.1.0', '10.0.0.0/24')).toBe(false)
  })

  it('IPv4 CIDR /0 matches all', () => {
    expect(matchPattern('192.168.1.1', '0.0.0.0/0')).toBe(true)
  })

  it('IPv4 CIDR /32 exact', () => {
    expect(matchPattern('10.0.0.5', '10.0.0.5/32')).toBe(true)
    expect(matchPattern('10.0.0.6', '10.0.0.5/32')).toBe(false)
  })

  it('IPv4 exact match (no CIDR)', () => {
    expect(matchPattern('10.0.0.1', '10.0.0.1')).toBe(true)
    expect(matchPattern('10.0.0.2', '10.0.0.1')).toBe(false)
  })

  // --- IPv6 ---
  it('IPv6 exact match', () => {
    expect(matchPattern('::1', '::1')).toBe(true)
  })

  it('IPv6 CIDR matches the complete prefix', () => {
    expect(matchPattern('fe80::1', 'fe80::1/64')).toBe(true)
    expect(matchPattern('fe80::2', 'fe80::1/64')).toBe(true)
    expect(matchPattern('fe81::1', 'fe80::1/64')).toBe(false)
    expect(matchPattern('2001:db8:0:1::9', '2001:db8::/48')).toBe(true)
    expect(matchPattern('2001:db9::1', '2001:db8::/48')).toBe(false)
  })

  it('IPv6 CIDR supports /0 and /128 boundaries', () => {
    expect(matchPattern('fd00::1', '::/0')).toBe(true)
    expect(matchPattern('2001:db8::1', '2001:db8::1/128')).toBe(true)
    expect(matchPattern('2001:db8::2', '2001:db8::1/128')).toBe(false)
  })

  it('rejects malformed IPv6 addresses and prefix lengths', () => {
    expect(matchPattern('2001:db8::1', '2001:db8::/129')).toBe(false)
    expect(matchPattern('2001:db8::1', '2001:db8::/-1')).toBe(false)
    expect(matchPattern('2001:db8::zz', '2001:db8::/64')).toBe(false)
  })

  // --- Malformed ---
  it('malformed CIDR bits > 32 does not match', () => {
    expect(matchPattern('10.0.0.1', '10.0.0.0/33')).toBe(false)
  })

  it('rejects IPv4 octets outside 0-255', () => {
    expect(matchPattern('10.0.0.1', '999.0.0.0/8')).toBe(false)
    expect(matchPattern('999.0.0.1', '10.0.0.0/8')).toBe(false)
  })

  it('empty pattern matches nothing', () => {
    expect(matchPattern('example.com', '')).toBe(false)
  })

  it('hostname against CIDR does not match', () => {
    expect(matchPattern('example.com', '10.0.0.0/24')).toBe(false)
  })
})

describe('evaluateScope', () => {
  const policy = (targets: string[], excludeTargets: string[] = []) =>
    ({ targets, excludeTargets })

  // S1: Exact hostname
  it('S1: exact hostname in-scope', () => {
    const r = evaluateScope('example.com', policy(['example.com']))
    expect(r.status).toBe('in-scope')
    expect((r as { matchedBy: string }).matchedBy).toBe('example.com')
  })

  it('S1: case-insensitive', () => {
    expect(evaluateScope('EXAMPLE.COM', policy(['example.com'])).status).toBe('in-scope')
  })

  it('S1: no substring', () => {
    expect(evaluateScope('notexample.com', policy(['example.com'])).status).toBe('out-of-scope')
  })

  it('S1: no implicit subdomain', () => {
    expect(evaluateScope('sub.example.com', policy(['example.com'])).status).toBe('out-of-scope')
  })

  // S2: Wildcard
  it('S2: wildcard subdomain', () => {
    expect(evaluateScope('sub.example.com', policy(['*.example.com'])).status).toBe('in-scope')
  })

  it('S2: wildcard deep subdomain', () => {
    expect(evaluateScope('a.b.example.com', policy(['*.example.com'])).status).toBe('in-scope')
  })

  it('S2: wildcard includes bare domain', () => {
    expect(evaluateScope('example.com', policy(['*.example.com'])).status).toBe('in-scope')
  })

  it('S2: wildcard does not match unrelated', () => {
    expect(evaluateScope('notexample.com', policy(['*.example.com'])).status).toBe('out-of-scope')
  })

  // S3: CIDR
  it('S3: IPv4 CIDR in range', () => {
    expect(evaluateScope('10.0.0.1', policy(['10.0.0.0/24'])).status).toBe('in-scope')
  })

  it('S3: IPv4 CIDR boundary', () => {
    expect(evaluateScope('10.0.0.255', policy(['10.0.0.0/24'])).status).toBe('in-scope')
  })

  it('S3: IPv4 CIDR out of range', () => {
    expect(evaluateScope('10.0.1.0', policy(['10.0.0.0/24'])).status).toBe('out-of-scope')
  })

  // S4: Exclude wins
  it('S4: exclude overrides include', () => {
    const r = evaluateScope('dev.example.com', policy(['*.example.com'], ['dev.example.com']))
    expect(r.status).toBe('excluded')
  })

  it('S4: non-excluded still in-scope', () => {
    const r = evaluateScope('prod.example.com', policy(['*.example.com'], ['dev.example.com']))
    expect(r.status).toBe('in-scope')
  })

  // S5: Input normalization
  it('S5: strips port', () => {
    expect(evaluateScope('example.com:8080', policy(['example.com'])).status).toBe('in-scope')
  })

  it('S5: strips trailing dot', () => {
    expect(evaluateScope('example.com.', policy(['example.com'])).status).toBe('in-scope')
  })

  it('S5: extracts hostname from URL', () => {
    expect(evaluateScope('http://example.com/path', policy(['example.com'])).status).toBe('in-scope')
  })

  it('S5: IPv4-mapped IPv6', () => {
    expect(evaluateScope('::ffff:10.0.0.1', policy(['10.0.0.0/24'])).status).toBe('in-scope')
  })

  // S6: Malformed
  it('S6: empty subject → out-of-scope', () => {
    expect(evaluateScope('', policy(['example.com'])).status).toBe('out-of-scope')
  })

  it('S6: malformed CIDR bits → no match, no throw', () => {
    expect(evaluateScope('10.0.0.1', policy(['10.0.0.0/33'])).status).toBe('out-of-scope')
  })

  // No-scope
  it('no scope configured → no-scope', () => {
    expect(evaluateScope('anything', policy([])).status).toBe('no-scope')
  })

  it('no scope configured (empty both) → no-scope', () => {
    expect(evaluateScope('anything', policy([], [])).status).toBe('no-scope')
  })

  // Properties
  it('normalize does not change decision', () => {
    const subjects = ['Example.COM', 'example.com:443', 'example.com.', 'http://example.com/x']
    const p = policy(['example.com'])
    for (const s of subjects) {
      expect(evaluateScope(s, p).status).toBe('in-scope')
    }
  })

  it('case does not change decision', () => {
    const p = policy(['example.com', '10.0.0.0/24'])
    expect(evaluateScope('EXAMPLE.COM', p).status).toBe(evaluateScope('example.com', p).status)
  })
})

// D40 (#868): an operator who allows `127.0.0.1` and then runs
// `curl http://localhost:8443` was told the request was out of scope, because
// the classifier compared text. One machine answers to all three names.
describe('loopback: 127.0.0.1, localhost and ::1 are one machine', () => {
  const policy = (targets: string[], excludeTargets: string[] = []) =>
    ({ targets, excludeTargets })
  const LOOPBACK = ['127.0.0.1', 'localhost', '::1'] as const

  // Point 2: a subject in the loopback set matches when any member matches the
  // pattern by the ordinary rules, so a CIDR that contains 127.0.0.1 or ::1
  // covers the name too.
  const inScope: Array<{ pattern: string; subjects: string[] }> = [
    { pattern: '127.0.0.1', subjects: ['localhost', 'http://localhost:8443/x', '[::1]:8080', '::1'] },
    { pattern: 'localhost', subjects: ['127.0.0.1', '::1'] },
    { pattern: '::1', subjects: ['127.0.0.1', 'localhost'] },
    { pattern: '127.0.0.0/8', subjects: ['localhost', '::1'] },
    { pattern: '::/0', subjects: ['localhost', '127.0.0.1'] },
    { pattern: '::/126', subjects: ['localhost', '127.0.0.1'] }
  ]

  for (const { pattern, subjects } of inScope) {
    for (const subject of subjects) {
      it(`matchPattern(${JSON.stringify(subject)}, ${JSON.stringify(pattern)})`, () => {
        expect(matchPattern(subject, pattern)).toBe(true)
      })

      it(`classifyScope(${JSON.stringify(subject)}) against ${JSON.stringify(pattern)}`, () => {
        expect(classifyScope(subject, policy([pattern]))).toEqual({
          status: 'in-scope', distance: 'in_scope', matchedBy: pattern
        })
      })
    }
  }

  it('keeps 127.0.0.2 in scope through the CIDR alone', () => {
    expect(matchPattern('127.0.0.2', '127.0.0.0/8')).toBe(true)
    expect(classifyScope('127.0.0.2', policy(['127.0.0.0/8'])).status).toBe('in-scope')
  })

  // Point 1: nothing else joins the set, however close it looks.
  it('does not widen the set to the rest of 127.0.0.0/8 or to localhost-like names', () => {
    const nonMembers = ['127.0.0.2', '127.0.0.0', '127.1.2.3', '0.0.0.0', 'foo.localhost', 'localhost.localdomain']
    for (const subject of nonMembers) {
      expect({ subject, match: matchPattern(subject, '127.0.0.1') })
        .toEqual({ subject, match: false })
      expect({ subject, status: classifyScope(subject, policy(['127.0.0.1'])).status })
        .toEqual({ subject, status: 'out-of-scope' })
    }
  })

  it('reads every spelling of the IPv6 loopback as the same machine', () => {
    for (const subject of ['0:0:0:0:0:0:0:1', '0000:0000:0000:0000:0000:0000:0000:0001']) {
      expect({ subject, match: matchPattern(subject, '127.0.0.1') }).toEqual({ subject, match: true })
      expect({ subject, status: classifyScope(subject, policy(['localhost'])).status })
        .toEqual({ subject, status: 'in-scope' })
    }
  })

  // Point 2, exclusion half: excluding any one member excludes all three, and
  // exclusion still wins over inclusion.
  it('excluding any one member excludes all three', () => {
    for (const ex of LOOPBACK) {
      for (const subject of ['127.0.0.1', 'localhost', '::1', 'http://localhost']) {
        expect({ ex, subject, ...classifyScope(subject, policy(['10.0.0.0/8', 'localhost'], [ex])) })
          .toEqual({ ex, subject, status: 'excluded', distance: 'excluded', matchedBy: ex })
      }
    }
  })

  it('an exclusion of 127.0.0.1 excludes http://localhost', () => {
    expect(classifyScope('http://localhost', policy(['10.0.0.0/8', 'localhost'], ['127.0.0.1'])))
      .toEqual({ status: 'excluded', distance: 'excluded', matchedBy: '127.0.0.1' })
  })

  it('no scope configured is unchanged', () => {
    for (const subject of LOOPBACK) {
      expect({ subject, ...classifyScope(subject, policy([], [])) })
        .toEqual({ subject, status: 'no-scope', distance: 'in_scope' })
    }
  })

  // Point 2, in full: three spellings, each written as the pattern.
  it('all nine spelling pairs match', () => {
    for (const subject of LOOPBACK) {
      for (const pattern of LOOPBACK) {
        expect({ subject, pattern, match: matchPattern(subject, pattern) })
          .toEqual({ subject, pattern, match: true })
      }
    }
  })

  // Point 5: delivery reads the same decision, so a host that is now in scope is
  // delivered. The control line keeps the assertion from passing because
  // everything is in scope.
  it('places localhost in scope when 127.0.0.1 is in scope', () => {
    const scope = { targets: ['127.0.0.1'], excludeTargets: [] }
    expect(classifyScope('localhost', scope).distance).toBe('in_scope')
    expect(classifyScope('example.com', scope).distance).not.toBe('in_scope')
  })
})

describe('hostGroupOf', () => {
  it('groups an IPv4 address by its /24', () => {
    expect(hostGroupOf('10.0.0.5')).toBe('10.0.0.0/24')
    expect(hostGroupOf('10.0.0.77')).toBe('10.0.0.0/24')
    expect(hostGroupOf('10.0.1.5')).toBe('10.0.1.0/24')
  })

  it('groups an IPv6 address by its /64, in lowercase without leading zeros', () => {
    expect(hostGroupOf('2001:DB8:0:1::5')).toBe('2001:db8:0:1::/64')
    expect(hostGroupOf('2001:0db8:0000:0001:0000:0000:0000:0005')).toBe('2001:db8:0:1::/64')
    expect(hostGroupOf('::1')).toBe('0:0:0:0::/64')
  })

  it('groups a name by its registrable domain', () => {
    expect(hostGroupOf('dev.target.com')).toBe('target.com')
    expect(hostGroupOf('a.target.co.uk')).toBe('target.co.uk')
    expect(hostGroupOf('target.com')).toBe('target.com')
  })

  it('reads raw input: a URL, a port, a bracketed address', () => {
    expect(hostGroupOf('https://dev.target.com:8443/x')).toBe('target.com')
    expect(hostGroupOf('10.0.0.5:80')).toBe('10.0.0.0/24')
    expect(hostGroupOf('[2001:db8:0:1::5]:443')).toBe('2001:db8:0:1::/64')
  })

  it('keeps an empty string empty', () => {
    expect(hostGroupOf('')).toBe('')
  })

  it('leaves what is neither an address nor a name as it is: a range, an address list', () => {
    expect(hostGroupOf('10.0.0.0/16')).toBe('10.0.0.0/16')
    expect(hostGroupOf('10.0.0.1-10')).toBe('10.0.0.1-10')
    expect(hostGroupOf('2001:db8::/32')).toBe('2001:db8::/32')
    expect(hostGroupOf('1.2.3')).toBe('1.2.3')
  })
})


describe('name and address scope decisions (Spec 077 D17)', () => {
  const policy = {
    targets: ['allowed.example', '203.0.113.1'],
    excludeTargets: ['excluded.example', '203.0.113.2']
  }
  const angles = [
    ['allowed.example', ['in-scope', 'conflict', 'in-scope', 'in-scope']],
    ['excluded.example', ['conflict', 'excluded', 'excluded', 'excluded']],
    ['other.example', ['unknown', 'excluded', 'out-of-scope', 'out-of-scope']],
    [undefined, ['in-scope', 'excluded', 'out-of-scope', 'unknown']]
  ] as const
  const addresses = ['203.0.113.1', '203.0.113.2', '203.0.113.3', undefined] as const
  for (const [name, decisions] of angles) {
    it.each(addresses.map((address, i) => [address, decisions[i]] as const))(
      `classifies ${name ?? 'no name'} and %s as %s`, (address, expected) => {
        expect(classifyScopeFaces(name, address, policy).status).toBe(expected)
      }
    )
  }

  it('asks when a lone recorded face has no comparable scope patterns', () => {
    expect(classifyScopeFaces('other.example', undefined, { targets: ['203.0.113.0/24'], excludeTargets: [] }))
      .toEqual({ status: 'unknown' })
    expect(classifyScopeFaces(undefined, '2001:db8::10', { targets: ['*.example'], excludeTargets: [] }))
      .toEqual({ status: 'unknown' })
    expect(classifyScopeFaces('excluded.example', '203.0.113.2', { targets: [], excludeTargets: policy.excludeTargets }))
      .toEqual({ status: 'no-scope' })
  })
})

describe('isLocalTrafficTarget', () => {
  it.each(['127.0.0.1', '127.5.6.7', '::1', 'localhost'])('%s is this machine', (subject) => {
    expect(isLocalTrafficTarget(subject)).toBe(true)
  })

  it.each(['10.0.0.5', 'example.com', '', null, undefined])('%s is not', (subject) => {
    expect(isLocalTrafficTarget(subject)).toBe(false)
  })
})

describe('scopeListsLocalTraffic', () => {
  it.each([
    ['127.0.0.1'], ['localhost'], ['::1'], ['127.0.0.0/8'], ['127.5.0.0/16'], ['127.9.9.9'], ['0.0.0.0/0'], ['LOCALHOST']
  ])('%s can match this machine', (entry) => {
    expect(scopeListsLocalTraffic(['10.0.0.5', entry])).toBe(true)
  })

  it.each([['10.0.0.0/8'], ['example.com'], ['*.example.com'], ['192.168.1.1'], ['2001:db8::/32']])('%s cannot', (entry) => {
    expect(scopeListsLocalTraffic([entry])).toBe(false)
  })

  it('is false for an empty scope', () => {
    expect(scopeListsLocalTraffic([])).toBe(false)
  })

  // The shortcut in `deliver` rests on this: a subject that is local and in
  // scope implies an entry this function accepts.
  it('accepts every scope in which a local subject is in scope', () => {
    const subjects = ['127.0.0.1', '127.5.6.7', '::1', 'localhost']
    const scopes = [['127.0.0.1'], ['localhost'], ['::1'], ['127.0.0.0/8'], ['127.5.6.7'], ['127.5.0.0/16'], ['0.0.0.0/0'], ['::/0'], ['10.0.0.5']]
    for (const targets of scopes) {
      const anyLocalInScope = subjects.some(s => evaluateScope(s, { targets, excludeTargets: [] }).status === 'in-scope')
      if (anyLocalInScope) expect(scopeListsLocalTraffic(targets), targets.join()).toBe(true)
    }
  })
})
