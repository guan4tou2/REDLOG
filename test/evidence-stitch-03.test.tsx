// @vitest-environment jsdom
//
// Stitch 03: loot names its types and confidence in words, screenshots say how
// many are shown and name the file a delete is about.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { LootPanel } from '../src/renderer/src/components/LootPanel'
import { ScreenshotsView } from '../src/renderer/src/components/ScreenshotsView'

const confirmSpy = vi.hoisted(() => vi.fn(async () => false))
const toastSpy = vi.hoisted(() => vi.fn())
vi.mock('../src/renderer/src/components/ConfirmDialog', async (orig) => ({
  ...(await orig<typeof import('../src/renderer/src/components/ConfirmDialog')>()), confirm: confirmSpy
}))
const deferredSpy = vi.hoisted(() => vi.fn())
vi.mock('../src/renderer/src/components/Toast', async (orig) => ({
  ...(await orig<typeof import('../src/renderer/src/components/Toast')>()), toast: toastSpy, toastDeferred: deferredSpy
}))

const w = (): { redlog: Record<string, any> } => window as unknown as { redlog: Record<string, any> }

beforeEach(() => { window.localStorage.clear(); window.localStorage.setItem('redlog-locale', 'en'); confirmSpy.mockClear(); toastSpy.mockClear(); deferredSpy.mockClear() })
afterEach(() => cleanup())

describe('loot', () => {
  const loot = (id: string, type: string, confidence: string, ts: number) => ({
    id, timestamp: ts, agentType: 'loot', targetId: '10.0.0.5',
    data: { source: 'shell', matches: [{ type, confidence, preview: `p-${id}` }] }
  })
  const mount = (items: unknown[]): void => {
    w().redlog = { events: { queryPage: vi.fn(async () => ({ items, hasMore: false, nextCursor: null })), onNewBatch: () => () => {} } }
    render(<I18nProvider><LootPanel /></I18nProvider>)
  }

  it('names a type and its confidence in words', async () => {
    mount([loot('a', 'ntlm_hash', 'high', 2), loot('b', 'jwt', 'medium', 1)])
    await screen.findByText('p-a')
    expect(screen.getAllByText('NTLM hash').length).toBeGreaterThan(0)
    expect(screen.getByText('High confidence')).toBeTruthy()
    expect(screen.getByText('Medium confidence')).toBeTruthy()
  })

  it('keeps the stored name for a type this build has no word for', async () => {
    mount([loot('a', 'plugin_made_up', 'high', 2)])
    await screen.findByText('p-a')
    expect(screen.getAllByText('plugin made up').length).toBeGreaterThan(0)
  })
})

describe('screenshots', () => {
  const shot = (id: string, trigger: string) => ({
    id, timestamp: 1_000_000 + Number(id.replace(/\D/g, '')), agentType: 'screenshot', targetId: null,
    data: { filename: `${id}.png`, filePath: `/x/${id}.png`, trigger, sha256: `sha-${id}`.padEnd(64, '0') }
  })
  const install = (hasMore = false): void => {
    const items = [shot('s1', 'manual'), shot('s2', 'periodic')]
    w().redlog = {
      events: { queryScreenshotPage: vi.fn(async () => ({ items, hasMore, nextCursor: hasMore ? 'n' : null })), onNewBatch: () => () => {} },
      screenshot: { deleteFile: vi.fn(async () => ({ ok: true })) }, artifacts: { reveal: vi.fn(async () => true) }
    }
    render(<I18nProvider><ScreenshotsView /></I18nProvider>)
  }

  // The Evidence tab carries the project's count; a second one here is only
  // for when the list is not everything.
  it('states no second count when everything is loaded', async () => {
    install()
    await screen.findByTestId('screenshot-list')
    expect(screen.queryByTestId('screenshots-summary')).toBeNull()
  })

  it('does not pass a partial page off as the whole: it says more is available', async () => {
    install(true)
    expect((await screen.findByTestId('screenshots-summary')).textContent).toBe('2 loaded, more available · newest first')
  })

  // B9: a delete is undone, not confirmed. The preview closes, the tile goes,
  // and the file is deleted only when the undo window closes.
  it('names the file a delete is about, and asks nothing first', async () => {
    install()
    // The row opens its preview; delete is there.
    fireEvent.click((await screen.findByText('s1.png')).closest('[role="button"]') as HTMLElement)
    fireEvent.click(await screen.findByTestId('screenshot-delete'))
    expect(confirmSpy).not.toHaveBeenCalled()
    await waitFor(() => expect(deferredSpy).toHaveBeenCalled())
    const message = deferredSpy.mock.calls[0][0] as string
    expect(message).toContain('s1.png')
    expect(message).not.toContain('system.screenshot_deleted')
  })

  it('closes the preview, marks the row deleted, and deletes nothing until the window closes', async () => {
    install()
    fireEvent.click((await screen.findByText('s1.png')).closest('[role="button"]') as HTMLElement)
    fireEvent.click(await screen.findByTestId('screenshot-delete'))
    expect(screen.queryByTestId('screenshot-lightbox')).toBeNull()
    // The row stays (its event is still in the hash chain) and reads as deleted.
    const row = (name: string): HTMLElement => screen.getByText(name).closest('[role="button"]') as HTMLElement
    await waitFor(() => expect(row('s1.png').className).toContain('opacity-70'))
    expect(w().redlog.screenshot.deleteFile).not.toHaveBeenCalled()
    const commit = deferredSpy.mock.calls[0][1] as () => void
    commit()
    await waitFor(() => expect(w().redlog.screenshot.deleteFile).toHaveBeenCalledWith('s1', '/x/s1.png'))
  })

  it('puts the row back on Undo', async () => {
    install()
    fireEvent.click((await screen.findByText('s2.png')).closest('[role="button"]') as HTMLElement)
    fireEvent.click(await screen.findByTestId('screenshot-delete'))
    const row = (): HTMLElement => screen.getByText('s2.png').closest('[role="button"]') as HTMLElement
    await waitFor(() => expect(row().className).toContain('opacity-70'))
    const { revert } = deferredSpy.mock.calls[0][2] as { revert: () => void }
    act(() => revert())
    expect(row().className).not.toContain('opacity-70')
    expect(w().redlog.screenshot.deleteFile).not.toHaveBeenCalled()
  })
})
