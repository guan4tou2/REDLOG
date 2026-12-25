import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { applyScopeImport, MAX_RULES, planScopeImport, readBurpHost, readForeignScope, type ForeignScope } from '../src/core/scope-import'
import { resolveProfile, profileToInitialConfig } from '../src/core/profile-import'
import { MAX_PROFILE_BYTES, readProfileFile } from '../src/core/profile-file'
import { readScopeFile } from '../src/core/config'
import { matchPattern } from '../src/core/scope-evaluator'

// #175, #176: the engagement's scope has usually been written once already, in
// the proxy. Only what RedLog's matcher says exactly comes across; every other
// rule is named with its reason. The fixtures are synthetic: the Burp file
// follows the `target.scope` block of the project options Burp Suite
// Professional 2026.1.5 ships as its defaults, with made-up hosts.

const FIXTURES = path.join(__dirname, 'fixtures', 'scope-import')
const fixture = (name: string): unknown => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf-8'))
const EMPTY = { targets: [], excludeTargets: [] }

function scopeOf(data: unknown): ForeignScope {
  const r = readForeignScope(data)
  if (!r || !r.ok) throw new Error(`not a scope: ${JSON.stringify(r)}`)
  return r.scope
}

describe('Burp host regexes', () => {
  it.each([
    ['^www\\.example\\.com$', 'www.example.com'],
    ['^(.*\\.)?example\\.com$', '*.example.com'],
    ['^(?:.*\\.)?example\\.com$', '*.example.com'],
    ['^\\Qexample.com\\E$', 'example.com'],
    ['^192\\.168\\.1\\.10$', '192.168.1.10'],
    ['^my\\-host\\.example\\.com$', 'my-host.example.com'],
    ['^my-host\\.example\\.com$', 'my-host.example.com'],
    // Burp compares hosts without regard to case (measured: ^Case\.test$ let case.test through).
    ['^WWW\\.Example\\.com$', 'www.example.com'],
    ['10.1.1.0/24', '10.1.1.0/24']
  ])('%s is exactly %s', (regex, entry) => {
    expect(readBurpHost(regex)).toEqual({ kind: 'entry', entry })
  })

  it('reads ^.*\\.example\\.com$ as subdomains only, which needs pairing', () => {
    expect(readBurpHost('^.*\\.example\\.com$')).toEqual({ kind: 'subdomains', domain: 'example.com' })
  })

  it.each([
    ['^(dev|stage)\\.example\\.io$', 'regex'],
    ['^app[0-9]+\\.example\\.com$', 'regex'],
    ['^api-v?\\.x\\.com$', 'regex'],
    // An unescaped dot matches any character, so this is not one host.
    ['^example.com$', 'regex'],
    // No dot before the domain: also matches badexample.com.
    ['^.*example\\.com$', 'regex'],
    ['example\\.com', 'unanchored'],
    ['.*example\\.com', 'unanchored'],
    ['10.0.0.5', 'unanchored'],
    ['^example\\.com\\$', 'unanchored'],
    ['10.1.1-20.1-127', 'ipRange'],
    ['^.*$', 'anyHost'],
    ['', 'anyHost'],
    ['.*', 'anyHost'],
    ['10.0.0.0/33', 'notHost']
  ])('%s is refused as %s', (regex, reason) => {
    expect(readBurpHost(regex)).toEqual({ kind: 'refused', reason })
  })

  it('refuses an over-long field without scanning it', () => {
    expect(readBurpHost(`^${'a'.repeat(600)}$`)).toEqual({ kind: 'refused', reason: 'tooLong' })
  })

  it('reads a catastrophic-backtracking pattern in linear time and refuses it', () => {
    // Never compiled, so `(a+)+$` cannot backtrack. Measured, not assumed.
    const hostile = `^(a+)+${'a'.repeat(400)}!$`
    const start = performance.now()
    for (let i = 0; i < 1000; i++) readBurpHost(hostile)
    expect(performance.now() - start).toBeLessThan(500)
    expect(readBurpHost(hostile)).toEqual({ kind: 'refused', reason: 'regex' })
  })
})

describe('an advanced-mode Burp project options file', () => {
  const plan = planScopeImport(scopeOf(fixture('burp-advanced.json')), EMPTY)

  it('adds only the rules RedLog matches exactly', () => {
    expect(plan.format).toBe('burp')
    expect(plan.addTargets).toEqual(['acme-corp.test', '*.acme-staging.test', '10.20.0.0/16', '*.acme-corp.test'])
    expect(plan.addExcludes).toEqual(['status.acme-corp.test'])
  })

  it('names every other rule as written, with its reason', () => {
    expect(plan.refused).toEqual([
      { list: 'include', rule: 'protocol https, host ^api\\.acme-corp\\.example$, port ^443$', reason: 'protocol' },
      { list: 'include', rule: 'host ^(dev|qa)\\.acme-corp\\.example$', reason: 'regex' },
      { list: 'include', rule: 'host ^old\\.acme-corp\\.test$', reason: 'disabled' },
      { list: 'exclude', rule: 'host ^app\\.acme-corp\\.test$, file ^/logout.*', reason: 'path' },
      { list: 'include', rule: 'host ^.*\\.partner\\.example$', reason: 'subdomainsOnly' }
    ])
    expect(plan.alreadyListed).toBe(0)
    expect(plan.unread).toBe(0)
  })

  it('pairs subdomains-only with the bare domain, giving exactly the same hosts', () => {
    // Burp: ^acme-corp\.test$ OR ^.*\.acme-corp\.test$. RedLog: acme-corp.test, *.acme-corp.test.
    for (const host of ['acme-corp.test', 'a.acme-corp.test', 'a.b.acme-corp.test']) {
      expect(plan.addTargets.some((e) => matchPattern(host, e))).toBe(true)
    }
    for (const host of ['badacme-corp.test', 'acme-corp.test.evil.example']) {
      expect(plan.addTargets.some((e) => matchPattern(host, e))).toBe(false)
    }
  })
})

describe('a simple-mode Burp file of URL prefixes', () => {
  // Measured on Burp 2026.1.5: a prefix is a string prefix, so `plain.test`
  // also lets plain.test.evil through, with or without "include subdomains",
  // and `host/` covers only the default port. None is a set of hosts.
  it('imports none of them, and names the narrowest limit of each', () => {
    const plan = planScopeImport(scopeOf(fixture('burp-simple.json')), EMPTY)
    expect(plan.addTargets).toEqual([])
    expect(plan.addExcludes).toEqual([])
    expect(plan.refused.map((r) => [r.list, r.rule, r.reason])).toEqual([
      ['include', 'acme-corp.test', 'prefix'],
      ['include', '192.0.2.10', 'prefix'],
      ['include', 'https://portal.acme-corp.example', 'protocol'],
      ['include', 'legacy.acme-corp.example:8443', 'port'],
      ['exclude', 'shop.acme-corp.test/logout', 'path']
    ])
    expect(scopeOf({ target: { scope: { include: [{ enabled: true, prefix: 'a.test/' }] } } }).refused[0].reason).toBe('port')
  })
})

describe('a Caido scope', () => {
  const preset = fixture('caido-preset.json')

  it('adds literal hosts, pairs *.domain with its domain, and refuses other globs', () => {
    const plan = planScopeImport(scopeOf(preset), EMPTY)
    expect(plan.format).toBe('caido')
    expect(plan.addTargets).toEqual(['acme-corp.test', '198.51.100.7', '*.acme-corp.test'])
    expect(plan.addExcludes).toEqual(['status.acme-corp.test'])
    expect(plan.refused.map((r) => [r.rule, r.reason])).toEqual([
      ['app?.acme-corp.example', 'glob'],
      ['*.cdn.acme-corp.example', 'subdomainsOnly']
    ])
  })

  it('reads a one-element list the same, and does not pick one of several presets', () => {
    expect(readForeignScope([preset])).toEqual(readForeignScope(preset))
    expect(readForeignScope([{ allowlist: ['a.test'] }, { allowlist: ['b.test'] }])).toEqual({ ok: false, failure: { code: 'presets', count: 2 } })
  })

  it('refuses * as every host', () => {
    expect(scopeOf({ allowlist: ['*'], denylist: [] }).refused).toEqual([{ list: 'include', rule: '*', reason: 'anyHost' }])
  })
})

describe('merging into the scope that is there', () => {
  const scope = scopeOf(fixture('burp-advanced.json'))

  it('does not add a rule twice, and counts the ones already there', () => {
    const current = { targets: ['acme-corp.test', '10.20.0.0/16'], excludeTargets: ['status.acme-corp.test'] }
    const plan = planScopeImport(scope, current)
    expect(plan.addTargets).toEqual(['*.acme-staging.test', '*.acme-corp.test'])
    expect(plan.addExcludes).toEqual([])
    expect(plan.alreadyListed).toBe(3)
    expect(applyScopeImport(plan, current)).toEqual({
      targets: ['acme-corp.test', '10.20.0.0/16', '*.acme-staging.test', '*.acme-corp.test'],
      excludeTargets: ['status.acme-corp.test']
    })
  })

  it('pairs subdomains-only with a bare domain the current scope already has', () => {
    const plan = planScopeImport(scope, { targets: ['partner.example'], excludeTargets: [] })
    expect(plan.addTargets).toContain('*.partner.example')
    expect(plan.refused.some((r) => r.reason === 'subdomainsOnly')).toBe(false)
  })

  it('counts subdomains-only as already there when a wildcard covers them', () => {
    const plan = planScopeImport(scope, { targets: ['*.example'], excludeTargets: [] })
    expect(plan.refused.some((r) => r.reason === 'subdomainsOnly')).toBe(false)
    expect(plan.addTargets).not.toContain('*.partner.example')
  })

  it('does not pair across lists: an excluded domain does not widen the targets', () => {
    const plan = planScopeImport(scope, { targets: [], excludeTargets: ['partner.example'] })
    expect(plan.refused.some((r) => r.reason === 'subdomainsOnly')).toBe(true)
  })
})

describe('malformed, empty, huge and hostile files', () => {
  it('names malformed rules instead of throwing', () => {
    const s = scopeOf({ target: { scope: { advanced_mode: true, include: [null, 7, 'x', { enabled: 'yes', host: '^a\\.test$' }, { enabled: true, host: 5 }], exclude: 'nope' } } })
    expect(s.targets).toEqual([])
    expect(s.refused.map((r) => r.reason)).toEqual(['malformed', 'malformed', 'malformed', 'malformed', 'malformed'])
  })

  it('reads an empty Burp scope as nothing to add', () => {
    const plan = planScopeImport(scopeOf({ target: { scope: { advanced_mode: false, include: [], exclude: [] } } }), EMPTY)
    expect(plan).toEqual({ format: 'burp', addTargets: [], addExcludes: [], alreadyListed: 0, refused: [], unread: 0 })
  })

  it('stops reading at MAX_RULES and says how many it did not read', () => {
    const include = Array.from({ length: MAX_RULES + 7 }, (_, i) => ({ enabled: true, protocol: 'any', host: `^h${i}\\.acme-corp\\.test$`, port: '', file: '' }))
    const s = scopeOf({ target: { scope: { advanced_mode: true, include, exclude: [] } } })
    expect(s.targets).toHaveLength(MAX_RULES)
    expect(s.unread).toBe(7)
  })

  it('treats prototype keys as data', () => {
    const data = JSON.parse('{"__proto__":{"target":{"scope":{"include":[{"host":"^evil\\\\.test$"}]}}},"constructor":{"prototype":{"x":1}},"allowlist":["ok.test"],"denylist":[]}')
    const s = scopeOf(data)
    expect(s.targets).toEqual(['ok.test'])
    expect(({} as Record<string, unknown>).target).toBeUndefined()
    const rule = JSON.parse('{"__proto__":{"enabled":false},"host":"^a\\\\.test$"}')
    expect(scopeOf({ target: { scope: { include: [rule] } } }).targets).toEqual(['a.test'])
  })

  it('is null for anything that is neither, so the profile reader names the problem', () => {
    for (const d of [{ version: 1, scope: {} }, { target: {} }, { target: { scope: [] } }, ['a.test'], 'x', null]) expect(readForeignScope(d)).toBeNull()
  })
})

describe('the file on disk', () => {
  let dir: string
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-scope-import-')) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('refuses a file over the size limit before reading it', () => {
    const file = path.join(dir, 'big.json')
    fs.writeFileSync(file, '')
    fs.truncateSync(file, MAX_PROFILE_BYTES + 1)
    expect(readProfileFile(file)).toEqual({ status: 'failed', failure: { code: 'tooLarge', limit: MAX_PROFILE_BYTES } })
  })

  it('refuses a RedLog profile where only a proxy scope is taken', () => {
    const file = path.join(dir, 'p.json')
    fs.writeFileSync(file, JSON.stringify({ version: 1, scope: { targets: ['a.test'] } }))
    expect(readProfileFile(file, { scopeOnly: true })).toEqual({ status: 'failed', failure: { code: 'notScope' } })
    expect(readProfileFile(file).status).toBe('imported')
  })

  it('reads a Burp file set as the project scope file into exact entries only', () => {
    const file = path.join(dir, 'burp.json')
    fs.copyFileSync(path.join(FIXTURES, 'burp-advanced.json'), file)
    const read = readScopeFile(file)
    expect(read).toMatchObject({ ok: true, entries: ['acme-corp.test', '*.acme-staging.test', '10.20.0.0/16', '*.acme-corp.test'] })
    // And says what it left out, so a project is not narrowed silently.
    expect(read.ok && read.dropped).toMatchObject({ format: 'burp', excludes: 2, unread: 0 })
    expect(read.ok && read.dropped?.refused.map((r) => r.reason)).toEqual(['protocol', 'regex', 'disabled', 'subdomainsOnly'])
  })
})

describe('the create card reads a proxy scope as a profile', () => {
  it('carries the lists and the whole reading for the preview', () => {
    const r = resolveProfile(fixture('caido-preset.json'))
    expect(r.ok && r.profile.scope).toEqual({ targets: ['acme-corp.test', '198.51.100.7', '*.acme-corp.test'], excludeTargets: ['status.acme-corp.test'] })
    expect(r.ok && r.profile.source?.format).toBe('caido')
    expect(r.ok && Object.keys(profileToInitialConfig(r.profile).scope).sort()).toEqual(['excludeTargets', 'personalDomains', 'scopeFile', 'targets'])
  })

  it('still reads a RedLog profile as one, and still refuses an unversioned non-scope file', () => {
    expect(resolveProfile({ version: 1, scope: { targets: ['a.test'] } })).toEqual({ ok: true, profile: { scope: { targets: ['a.test'], excludeTargets: [] } } })
    expect(resolveProfile({ scope: { targets: ['a.test'] } })).toEqual({ ok: false, failure: { code: 'version', found: null } })
  })
})
