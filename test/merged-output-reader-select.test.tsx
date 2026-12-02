// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { EventContentReader } from '../src/renderer/src/components/EventContentReader'

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (k: string) => k }) }))
vi.mock('../src/renderer/src/components/CopyButton', () => ({ CopyButton: () => null }))
afterEach(cleanup)

const desc = (field: string, extra: Record<string, unknown> = {}) =>
  ({ field, status: 'available', ref: { projectId: 'p', eventId: 'e', field, version: 'v' }, bytes: 4, format: 'utf8', capture: 'unknown', ...extra })
const install = (list: unknown[]): void => {
  ;(window as any).redlog = { content: { list: vi.fn().mockResolvedValue({ ok: true, value: list }),
    read: vi.fn().mockResolvedValue({ ok: true, value: { offset: 0, end: 4, total: 4, text: 'text', format: 'utf8', hasMore: false, nextCursor: null } }), find: vi.fn() } }
}
const options = (): string[] => screen.getAllByRole('option').map(o => o.textContent ?? '')

it('a merged stdout entry is listed once, as the terminal output', async () => {
  install([desc('stdout', { merged: true })])
  render(<EventContentReader projectId="p" eventId="e"/>)
  await screen.findByText('text', { selector: 'pre' })
  expect(options()).toEqual(['content.terminalOutput'])
})
it('an unmarked row with both streams lists stdout and stderr', async () => {
  install([desc('stdout'), desc('stderr')])
  render(<EventContentReader projectId="p" eventId="e"/>)
  await screen.findByText('text', { selector: 'pre' })
  expect(options()).toEqual(['content.field.stdout', 'content.field.stderr'])
})
