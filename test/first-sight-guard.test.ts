// #315 gap 3: first-sight-guard.ts stops the app when the gate's first-sight
// listener is no longer first on web-contents-created.
import { describe, expect, it, vi } from 'vitest'
import { enforceFirstSight, firstSightGuardText, type FirstSightGuardDeps } from '../src/main/first-sight-guard'

function deps(over: Partial<FirstSightGuardDeps>): FirstSightGuardDeps & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    isFirst: () => true,
    listenerCount: () => 3,
    strict: true,
    locale: 'en-US',
    log: (line) => { calls.push(`log ${line}`) },
    exit: (code) => { calls.push(`exit ${code}`) },
    errorBox: (title, message) => { calls.push(`box ${title} | ${message}`) },
    quit: () => { calls.push('quit') },
    ...over
  }
}

describe('the first-sight guard', () => {
  it('lets the app go on, and does nothing else, while first sight is first', () => {
    const d = deps({})
    expect(enforceFirstSight(d)).toBe(true)
    expect(d.calls).toEqual([])
  })

  it('in dev and CI: logs the event and the count only, and exits 70 without a box', () => {
    const d = deps({ isFirst: () => false, strict: true })
    expect(enforceFirstSight(d)).toBe(false)
    expect(d.calls).toEqual(['log event=web-contents-created listeners=3', 'exit 70'])
  })

  it('packaged: logs, shows the neutral error in the system language, and quits; no exit 70', () => {
    for (const [locale, title] of [['en-US', 'RedLog cannot start'], ['zh-TW', 'RedLog 無法啟動'], ['zh-Hant-TW', 'RedLog 無法啟動']] as const) {
      const d = deps({ isFirst: () => false, strict: false, locale })
      expect(enforceFirstSight(d), locale).toBe(false)
      expect(d.calls[0]).toBe('log event=web-contents-created listeners=3')
      expect(d.calls[1]).toBe(`box ${title} | ${firstSightGuardText(locale).message}`)
      expect(d.calls.slice(2)).toEqual(['quit'])
    }
  })

  it('the error text says nothing about listeners or events', () => {
    for (const locale of ['en', 'zh-TW']) {
      const { title, message } = firstSightGuardText(locale)
      expect(`${title} ${message}`).not.toMatch(/listener|web-contents|event|ipc|監聽|事件/i)
    }
  })

  it('reads isFirst once per call, not at import', () => {
    const isFirst = vi.fn(() => true)
    enforceFirstSight(deps({ isFirst }))
    enforceFirstSight(deps({ isFirst }))
    expect(isFirst).toHaveBeenCalledTimes(2)
  })
})
