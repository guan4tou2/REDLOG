// @vitest-environment jsdom
//
// A4: Settings shows the open project's disk by store, and a confirmed cleanup
// of the large files no in-scope event uses. The confirmation is irreversible-
// grade: it names what stays (every event, the hash chain) and what goes.

import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ConfirmDialogContainer } from '../src/renderer/src/components/ConfirmDialog'
import StorageUsageGroup from '../src/renderer/src/components/settings/StorageUsageGroup'
import { I18nProvider, useI18n } from '../src/renderer/src/i18n'

const MB = 1024 * 1024
type Usage = NonNullable<Awaited<ReturnType<Window['redlog']['storage']['breakdown']>>>
const usage = (over: Partial<Usage> = {}): Usage => ({
  database: 2 * MB, httpBodies: 30 * MB, casts: 15 * MB, screenshots: 3 * MB,
  large: { count: 2, bytes: 27 * MB, newestAt: 1234 }, scoped: true, ...over
})

function Group(): JSX.Element { const { t } = useI18n(); return <StorageUsageGroup t={t} /> }
function mount(first: Usage | null) {
  localStorage.setItem('redlog-locale', 'en')
  const breakdown = vi.fn().mockResolvedValue(first)
  const cleanLarge = vi.fn().mockResolvedValue({ removed: 2, freedBytes: 27 * MB, failed: 0 })
  vi.stubGlobal('redlog', { storage: { breakdown, cleanLarge } })
  render(<I18nProvider><Group /><ConfirmDialogContainer /></I18nProvider>)
  return { breakdown, cleanLarge }
}

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals() })

it('lists the four stores and their total', async () => {
  mount(usage())
  const list = await screen.findByTestId('storage-breakdown')
  expect(within(list).getByText('Database')).toBeTruthy()
  expect(list.querySelector('[data-store="httpBodies"] dd')!.textContent).toBe('30.0 MB')
  expect(list.querySelector('[data-store="casts"] dt')!.textContent).toBe('Terminal recordings')
  expect(screen.getByTestId('storage-total').textContent).toBe('50.0 MB')
})

it('removes only after an acknowledged confirmation that names what stays, held to what was shown', async () => {
  const { cleanLarge, breakdown } = mount(usage())
  fireEvent.click(await screen.findByTestId('storage-clean'))
  const dialog = await screen.findByRole('dialog')
  expect(dialog.textContent).toContain('Every event stays on the timeline')
  expect(dialog.textContent).not.toContain('no scope')
  const confirm = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Remove 2 files' })
  expect(confirm.disabled).toBe(true)
  fireEvent.click(within(dialog).getByRole('checkbox'))
  fireEvent.click(confirm)
  await waitFor(() => expect(cleanLarge).toHaveBeenCalledExactlyOnceWith(1234))
  await waitFor(() => expect(breakdown).toHaveBeenCalledTimes(2))
})

it('warns that evidence goes too when the project has no scope', async () => {
  mount(usage({ scoped: false }))
  fireEvent.click(await screen.findByTestId('storage-clean'))
  expect((await screen.findByRole('dialog')).textContent).toContain('This project has no scope')
})

it('offers no cleanup when nothing is large, and says why', async () => {
  mount(usage({ large: { count: 0, bytes: 0, newestAt: 0 } }))
  expect((await screen.findByTestId('storage-large')).textContent).toContain('No large files can be removed')
  expect(screen.queryByTestId('storage-clean')).toBeNull()
})

it('says so when the sizes cannot be read', async () => {
  mount(null)
  expect((await screen.findByRole('alert')).textContent).toBe('Storage use could not be read')
})
