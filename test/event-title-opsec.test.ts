import { describe, expect, it } from 'vitest'
import { eventTitle } from '../src/renderer/src/lib/eventTitle'
import zhTW from '../src/renderer/src/i18n/zh-TW.json'
import type { RedLogEvent } from '../src/core/db/events'

// The title of a system.opsec_state_changed row.
//
// It used to be the English sentence the main process stored, inside a
// translated frame, and a changed primaryMac always read as "MAC a → b". Since
// the watched address follows the default route, docking a laptop changes it
// without anything being randomized. The title is now built from the delta the
// row carries.

const row = (data: Record<string, unknown>): RedLogEvent => ({
  id: 'e1', timestamp: 1, engagementId: 'eng', sessionId: 's', operatorId: 'op-1', agentType: 'system',
  hostname: 'h', sourceIP: null, targetId: null, data: { subtype: 'opsec_state_changed', ...data }, createdAt: 1
})
const zh = (key: string, vars?: Record<string, string | number>): string =>
  String((zhTW as Record<string, string>)[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(vars?.[k] ?? ''))

describe('an OPSEC change is titled from its delta', () => {
  it('a route that moved to another adapter is an adapter change, not a MAC change', () => {
    const changed = { primaryMac: { from: 'aa', to: 'bb' }, primaryAdapter: { from: 'Wi-Fi', to: 'Ethernet 3' } }
    expect(eventTitle(row({ changed, description: 'adapter Wi-Fi → Ethernet 3' }))).toBe('⇋ OPSEC: adapter Wi-Fi → Ethernet 3')
    expect(eventTitle(row({ changed }), zh)).toBe('⇋ OPSEC：網卡 Wi-Fi → Ethernet 3')
  })

  it('the same adapter with a new address is the MAC changing', () => {
    expect(eventTitle(row({ changed: { primaryMac: { from: 'aa', to: 'bb' } } }), zh)).toBe('⇋ OPSEC：MAC aa → bb')
  })

  it('is said in the reader\'s language whatever sentence was stored', () => {
    const stored = 'VPN down: wt0; hostname a → b'
    const changed = { vpn: { from: ['wt0'], to: [] }, hostname: { from: 'a', to: 'b' } }
    expect(eventTitle(row({ changed, description: stored }), zh)).toBe('⇋ OPSEC：VPN 中斷：wt0 · 主機名稱 a → b')
    expect(eventTitle(row({ changed, description: stored }))).toBe('⇋ OPSEC: VPN down: wt0 · hostname a → b')
  })

  it('names what came up and what went down, and an empty resolver list', () => {
    expect(eventTitle(row({ changed: { vpn: { from: ['tun0'], to: ['wg0'] } } }), zh)).toBe('⇋ OPSEC：VPN 連上：wg0 · VPN 中斷：tun0')
    expect(eventTitle(row({ changed: { dns: { from: [], to: ['1.1.1.1', '8.8.8.8'] } } }), zh)).toBe('⇋ OPSEC：DNS ∅ → 1.1.1.1,8.8.8.8')
  })

  it.each([
    ['no delta', {}],
    ['a delta that is not an object', { changed: 'vpn' }],
    ['a delta with nothing this knows', { changed: { somethingNew: { from: 1, to: 2 } } }]
  ])('a row with %s keeps the sentence it was stored with', (_name, data) => {
    expect(eventTitle(row({ ...data, description: 'MAC aa → bb' }), zh)).toBe('⇋ OPSEC：MAC aa → bb')
  })

  it('and has a title when nothing was stored either', () => {
    expect(eventTitle(row({}), zh)).toBe('⇋ OPSEC：狀態改變')
  })
})
