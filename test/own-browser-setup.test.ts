import { describe, it, expect } from 'vitest'
import { BROWSER_BACKGROUND_RULES, hasBackgroundRules, listenerParts, proxyFields, withBackgroundRules } from '../src/core/own-browser-setup'

describe('the values to type into a proxy client', () => {
  const l = { host: '127.0.0.1', port: 6661 }
  it('gives the listener as host and port for each client, and nothing to import', () => {
    expect(proxyFields('foxyproxy', l).filter((f) => f.copy).map((f) => f.value)).toEqual(['127.0.0.1', '6661'])
    expect(proxyFields('switchyomega', l).map((f) => [f.field, f.value])).toEqual([
      ['field.profileType', 'Proxy Profile'], ['field.protocol', 'HTTP'], ['field.server', '127.0.0.1'], ['field.port', '6661']
    ])
    expect(proxyFields('firefox', l).map((f) => f.field)).toEqual(['field.httpProxy', 'field.port', 'field.alsoHttps', 'field.noProxyFor'])
  })

  it('reads the listener URL', () => {
    expect(listenerParts('http://127.0.0.1:6661')).toEqual(l)
    expect(listenerParts('http://[::1]:7000')).toEqual({ host: '::1', port: 7000 })
    expect(listenerParts(null)).toBeNull()
    expect(listenerParts('nope')).toBeNull()
  })
})

describe('#38: browser background traffic marked personal', () => {
  it('adds the rules once, and takes out only the ones it added', () => {
    const mine = ['127.0.0.0/8', 'mail.example']
    const on = withBackgroundRules(mine, undefined, true)
    expect(on.personalDomains.slice(0, 2)).toEqual(mine)
    expect(on.backgroundRulesAdded).toEqual([...BROWSER_BACKGROUND_RULES])
    expect(hasBackgroundRules(on.personalDomains)).toBe(true)
    expect(withBackgroundRules(on.personalDomains, on.backgroundRulesAdded, true)).toEqual(on)
    expect(withBackgroundRules(on.personalDomains, on.backgroundRulesAdded, false)).toEqual({ personalDomains: mine, backgroundRulesAdded: [] })
    expect(hasBackgroundRules(mine)).toBe(false)
    expect(hasBackgroundRules(undefined)).toBe(false)
  })

  it('never removes a host the operator had added before the filter was turned on', () => {
    const mine = ['update.googleapis.com', 'mail.example']
    const on = withBackgroundRules(mine, [], true)
    expect(on.backgroundRulesAdded).not.toContain('update.googleapis.com')
    expect(on.personalDomains.filter((r) => r === 'update.googleapis.com')).toHaveLength(1)
    const off = withBackgroundRules(on.personalDomains, on.backgroundRulesAdded, false)
    expect(off.personalDomains).toEqual(mine)
  })

  it('reads as on when all the hosts are there, whoever added them', () => {
    expect(hasBackgroundRules([...BROWSER_BACKGROUND_RULES])).toBe(true)
    // Off with no record of what RedLog added takes nothing out.
    expect(withBackgroundRules([...BROWSER_BACKGROUND_RULES], undefined, false).personalDomains).toEqual([...BROWSER_BACKGROUND_RULES])
  })

  it('names hosts, not wildcards that could swallow a target', () => {
    for (const r of BROWSER_BACKGROUND_RULES) expect(r).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/)
  })
})
