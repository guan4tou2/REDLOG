import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { burpHostToEntry, readForeignScope } from '../src/core/scope-import'
import { resolveProfile, profileToInitialConfig } from '../src/core/profile-import'
import { readScopeFile } from '../src/core/config'

// #175: the engagement's scope has usually been written once already, in the
// proxy. These are the shapes Burp and Caido write it in.

const burpAdvanced = {
  target: {
    scope: {
      advanced_mode: true,
      include: [
        { enabled: true, protocol: 'any', host: '^.*\\.example\\.com$', port: '', file: '' },
        { enabled: true, protocol: 'https', host: '^app\\.example\\.org$', port: '^443$', file: '^/api/.*' },
        { enabled: true, protocol: 'any', host: '^10\\.0\\.0\\.5$', port: '', file: '' },
        { enabled: false, protocol: 'any', host: '^off\\.example\\.net$', port: '', file: '' },
        { enabled: true, protocol: 'any', host: '^(dev|stage)\\.example\\.io$', port: '', file: '' }
      ],
      exclude: [
        { enabled: true, protocol: 'any', host: '^logout\\.example\\.com$', port: '', file: '' }
      ]
    }
  }
}

describe('Burp host regexes', () => {
  it.each([
    ['^www\\.example\\.com$', 'www.example.com'],
    ['^.*\\.example\\.com$', '*.example.com'],
    ['^(.*\\.)?example\\.com$', '*.example.com'],
    ['.*example\\.com', '*.example.com'],
    ['^\\Qexample.com\\E$', 'example.com'],
    ['^192\\.168\\.1\\.10$', '192.168.1.10'],
    ['example.com', 'example.com']
  ])('%s → %s', (regex, entry) => {
    expect(burpHostToEntry(regex)).toBe(entry)
  })

  it.each(['^(dev|stage)\\.example\\.io$', '^app[0-9]+\\.example\\.com$', '^.*$', '^api-v?\\.x\\.com$'])('%s has no RedLog spelling', (regex) => {
    expect(burpHostToEntry(regex)).toBeNull()
  })
})

describe('readForeignScope', () => {
  it('reads an advanced-mode Burp scope, names what it left out and counts dropped limits', () => {
    const r = readForeignScope(burpAdvanced)
    expect(r).toEqual({
      ok: true,
      scope: {
        format: 'burp',
        targets: ['*.example.com', 'app.example.org', '10.0.0.5'],
        excludeTargets: ['logout.example.com'],
        skipped: ['^(dev|stage)\\.example\\.io$'],
        narrowed: 1
      }
    })
  })

  it('reads a simple-mode Burp scope of URL prefixes', () => {
    const r = readForeignScope({ target: { scope: { advanced_mode: false, include: [
      { enabled: true, prefix: 'https://shop.example.com/' },
      { enabled: true, prefix: 'https://example.com/admin', include_subdomains: true },
      { enabled: true, prefix: 'not a url at all' }
    ], exclude: [] } } })
    expect(r).toEqual({ ok: true, scope: { format: 'burp', targets: ['shop.example.com', '*.example.com'], excludeTargets: [], skipped: ['not a url at all'], narrowed: 1 } })
  })

  it('reads a Caido scope preset, alone or as a one-element list', () => {
    const preset = { name: 'acme', allowlist: ['*.acme.test', 'acme.test', '*acme*'], denylist: ['status.acme.test'] }
    const want = { ok: true, scope: { format: 'caido', targets: ['*.acme.test', 'acme.test'], excludeTargets: ['status.acme.test'], skipped: ['*acme*'], narrowed: 0 } }
    expect(readForeignScope(preset)).toEqual(want)
    expect(readForeignScope([preset])).toEqual(want)
  })

  it('does not pick one of several Caido presets', () => {
    expect(readForeignScope([{ allowlist: ['a.test'] }, { allowlist: ['b.test'] }])).toEqual({ ok: false, failure: { code: 'presets', count: 2 } })
  })

  it('refuses a scope none of whose rules converts, naming them', () => {
    expect(readForeignScope({ allowlist: ['*mid*'] })).toEqual({ ok: false, failure: { code: 'unconvertible', format: 'caido', skipped: ['*mid*'] } })
  })

  it('is null for anything else, so the profile reader names the problem', () => {
    for (const d of [{ version: 1, scope: {} }, { target: {} }, ['a.test'], 'x', null]) expect(readForeignScope(d)).toBeNull()
  })
})

describe('the create card reads a proxy scope as a profile', () => {
  it('carries the lists and where they came from', () => {
    const r = resolveProfile(burpAdvanced)
    expect(r.ok && r.profile.scope).toEqual({ targets: ['*.example.com', 'app.example.org', '10.0.0.5'], excludeTargets: ['logout.example.com'] })
    expect(r.ok && r.profile.source).toEqual({ format: 'burp', skipped: ['^(dev|stage)\\.example\\.io$'], narrowed: 1 })
    // The note about the source is for the card; it is not part of the config.
    expect(r.ok && Object.keys(profileToInitialConfig(r.profile).scope).sort()).toEqual(['excludeTargets', 'personalDomains', 'scopeFile', 'targets'])
  })

  it('still reads a RedLog profile as one, and still refuses an unversioned non-scope file', () => {
    expect(resolveProfile({ version: 1, scope: { targets: ['a.test'] } })).toEqual({ ok: true, profile: { scope: { targets: ['a.test'], excludeTargets: [] } } })
    expect(resolveProfile({ scope: { targets: ['a.test'] } })).toEqual({ ok: false, failure: { code: 'version', found: null } })
  })
})

describe('a Burp file as the project scope file', () => {
  let dir: string
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-burp-')) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('yields entries the evaluator can match, not regex text', () => {
    const file = path.join(dir, 'burp.json')
    fs.writeFileSync(file, JSON.stringify(burpAdvanced))
    expect(readScopeFile(file)).toEqual({ ok: true, entries: ['*.example.com', 'app.example.org', '10.0.0.5'] })
  })
})
