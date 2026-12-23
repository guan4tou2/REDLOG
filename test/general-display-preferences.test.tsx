// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { I18nProvider } from '../src/renderer/src/i18n'
import GeneralPage from '../src/renderer/src/components/settings/GeneralPage'
import { ToastContainer } from '../src/renderer/src/components/Toast'
import { applyDensity, DENSITY_KEY, recoverLayoutReset, resetLayoutPreferences, saveDensity } from '../src/renderer/src/lib/density'
import { RESET_SCALE_KEY, storedUiScale, UI_SCALE_KEY } from '../src/renderer/src/lib/uiScale'
import { setDisplayZone } from '../src/renderer/src/lib/time'

const mount = (): void => {
  render(<I18nProvider><GeneralPage /><ToastContainer /></I18nProvider>)
}
const button = (name: string): HTMLElement => screen.getByRole('button', { name })

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  setDisplayZone('local')
  localStorage.clear()
  applyDensity('comfortable')
  document.body.style.removeProperty('--app-zoom')
})

it('does not write on mount, previews the current layout, and only resets the two display keys', async () => {
  localStorage.setItem('redlog-locale', 'en')
  localStorage.setItem('unrelated', 'stay')
  setDisplayZone('utc')
  const write = vi.spyOn(Storage.prototype, 'setItem')
  mount()
  expect(write).not.toHaveBeenCalled()
  expect(screen.queryByText('Reset layout')).toBeNull()
  fireEvent.click(button('140%'))
  expect(document.documentElement.dataset.density).toBe('tight')
  act(() => saveDensity('comfortable', 1.4))
  // B9: the reset happens at once; Undo puts the scale and density back.
  fireEvent.click(button('Reset layout'))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('status').textContent).toMatch(/100%.*140%/)
  expect(localStorage.getItem(UI_SCALE_KEY)).toBeNull()
  fireEvent.click(button('Undo'))
  expect(localStorage.getItem(UI_SCALE_KEY)).toBe('1.4')
  expect(localStorage.getItem(DENSITY_KEY)).toBe('comfortable')
  expect(button('140%').getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(button('Reset layout'))
  await waitFor(() => expect(screen.queryByText('Reset layout')).toBeNull())
  expect(document.activeElement).toBe(button('100%'))
  expect(document.body.style.getPropertyValue('--app-zoom')).toBe('0.9')
  expect(localStorage.getItem(UI_SCALE_KEY)).toBeNull()
  expect(localStorage.getItem(DENSITY_KEY)).toBeNull()
  expect(localStorage.getItem(RESET_SCALE_KEY)).toBeNull()
  expect(localStorage.getItem('redlog-locale')).toBe('en')
  expect(localStorage.getItem('redlog-display-zone')).toBe('utc')
  expect(localStorage.getItem('unrelated')).toBe('stay')
})

it('shows the reset after a manual density change and hides it on returning to automatic', () => {
  mount()
  act(() => saveDensity('tight', 1))
  expect(button('Reset layout')).toBeTruthy()
  act(() => saveDensity(null, 1))
  expect(screen.queryByText('Reset layout')).toBeNull()
})

it('keeps the previous layout on a failed second removal and recovers on retry', async () => {
  mount()
  fireEvent.click(button('110%'))
  act(() => saveDensity('tight', 1.1))
  const remove = Storage.prototype.removeItem
  const deny = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key) {
    if (key === DENSITY_KEY) throw Error('blocked')
    remove.call(this, key)
  })
  fireEvent.click(button('Reset layout'))
  expect(await screen.findByRole('alert')).toBeTruthy()
  // A failed reset offers nothing to undo.
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  expect(button('110%').getAttribute('aria-pressed')).toBe('true')
  expect(localStorage.getItem(UI_SCALE_KEY)).toBe('1.1')
  expect(localStorage.getItem(DENSITY_KEY)).toBe('tight')
  deny.mockRestore()
  fireEvent.click(button('Reset layout'))
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  expect(document.documentElement.dataset.density).toBeUndefined()
})

it('keeps the previous zoom readable when both reset and rollback fail, then recovers on restart', () => {
  localStorage.setItem(UI_SCALE_KEY, '1.4')
  localStorage.setItem(DENSITY_KEY, 'comfortable')
  const { setItem, removeItem } = Storage.prototype
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key) {
    if (key === DENSITY_KEY) throw Error('blocked')
    removeItem.call(this, key)
  })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key === UI_SCALE_KEY) throw Error('read-only')
    setItem.call(this, key, value)
  })
  expect(() => resetLayoutPreferences()).toThrow('blocked')
  recoverLayoutReset()
  expect(localStorage.getItem(UI_SCALE_KEY)).toBeNull()
  expect(storedUiScale()).toBe(1.4)
  mount()
  expect(button('140%').getAttribute('aria-pressed')).toBe('true')
  vi.restoreAllMocks()
  recoverLayoutReset()
  expect(localStorage.getItem(UI_SCALE_KEY)).toBe('1.4')
  expect(localStorage.getItem(DENSITY_KEY)).toBe('comfortable')
  expect(localStorage.getItem(RESET_SCALE_KEY)).toBeNull()
})

it.each([
  ['1.4', null, null, 1],
  ['1.4', 'tight', '1.1', 1.1],
  ['1.4x', 'tight', null, 1]
] as const)('ignores a stale reset marker %s with density %s and scale %s', (marker, density, zoom, expected) => {
  localStorage.setItem(RESET_SCALE_KEY, marker)
  if (density) localStorage.setItem(DENSITY_KEY, density)
  if (zoom) localStorage.setItem(UI_SCALE_KEY, zoom)
  expect(storedUiScale()).toBe(expected)
  recoverLayoutReset()
  expect(localStorage.getItem(UI_SCALE_KEY)).toBe(zoom)
  expect(localStorage.getItem(RESET_SCALE_KEY)).toBeNull()
})

it('leaves both preferences untouched if the recovery marker cannot be saved', () => {
  localStorage.setItem(UI_SCALE_KEY, '1.4')
  localStorage.setItem(DENSITY_KEY, 'comfortable')
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('full') })
  expect(() => resetLayoutPreferences()).toThrow('full')
  expect(localStorage.getItem(UI_SCALE_KEY)).toBe('1.4')
  expect(localStorage.getItem(DENSITY_KEY)).toBe('comfortable')
})

it('survives denied storage and changes language, time zone and scale only after saving', () => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('en')
  const denied = (): never => { throw Error('blocked') }
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denied)
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(denied)
  recoverLayoutReset()
  mount()
  for (const name of ['繁體中文', 'UTC', '140%']) {
    fireEvent.click(button(name))
    expect(button(name).getAttribute('aria-pressed')).toBe('false')
  }
  expect(screen.getAllByRole('alert')).toHaveLength(3)
  write.mockRestore()
  for (const name of ['UTC', '140%', '繁體中文']) fireEvent.click(button(name))
  expect(document.documentElement.lang).toBe('zh-TW')
  expect(screen.queryByRole('alert')).toBeNull()
})
