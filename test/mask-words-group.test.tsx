// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import MaskWordsGroup from '../src/renderer/src/components/settings/MaskWordsGroup'
import type { ConfigState } from '../src/renderer/src/components/settings/SettingsShared'

// Synthetic values only.
const t = (k: string, v?: Record<string, string | number>): string => (v ? `${k} ${JSON.stringify(v)}` : k)
const cfg = (denylist: string[]): ConfigState => ({ redaction: { denylist } }) as unknown as ConfigState
let stopped: string[] = []
let tested: { words: string[] } | null = null

beforeEach(() => {
  stopped = []
  tested = null
  ;(window as unknown as { redlog: unknown }).redlog = {
    redaction: {
      stopped: () => Promise.resolve({ denylist: stopped, allowlist: [] }),
      testWords: (_text: string, words: string[]) => {
        tested = { words }
        return Promise.resolve({ view: 'v', viewSpans: 0, delivery: 'd', deliveryRules: [], skipped: 2, viewStopped: [], truncated: false })
      }
    }
  }
})
afterEach(() => cleanup())

const mount = (words: string[], setConfig: (c: ConfigState) => void = () => {}) =>
  render(<I18nProvider><MaskWordsGroup config={cfg(words)} setConfig={setConfig} t={t} /></I18nProvider>)

describe('MaskWordsGroup', () => {
  it('refuses an entry past the 200th in the box instead of dropping it on save', () => {
    const full = Array.from({ length: 200 }, (_, i) => `word-${i}`)
    const seen: ConfigState[] = []
    mount(full, (c) => seen.push(c))
    const box = screen.getByTestId('mask-words-list').querySelector('textarea')!
    fireEvent.change(box, { target: { value: 'one-more' } })
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
    expect(seen).toEqual([])
    expect(screen.getByTestId('list-field-rejected').textContent).toContain('settings.maskWordsFull')
    expect((box as HTMLTextAreaElement).value).toBe('one-more')
  })

  it('keeps a longer list from config.yaml whole when an entry is removed', () => {
    const long = Array.from({ length: 250 }, (_, i) => `word-${i}`)
    const seen: ConfigState[] = []
    mount(long, (c) => seen.push(c))
    fireEvent.click(screen.getAllByRole('button', { name: /word-0/ })[0])
    expect(seen.at(-1)!.redaction!.denylist).toHaveLength(249)
  })

  it('says how many saved entries the test box left out, which exports still apply', async () => {
    mount(['abc', 'acme'])
    fireEvent.change(screen.getByTestId('mask-words-sample'), { target: { value: 'sample text' } })
    fireEvent.click(screen.getByTestId('mask-words-run'))
    await waitFor(() => expect(screen.getByTestId('mask-words-skipped').textContent).toContain('"count":2'))
    expect(tested).toEqual({ words: ['abc', 'acme'] })
  })

  it('shows the patterns live capture stopped this session', async () => {
    stopped = ['/^a*a*c$/']
    mount(['/^a*a*c$/'])
    await waitFor(() => expect(screen.getByTestId('mask-words-stopped').textContent).toContain('/^a*a*c$/'))
  })
})
