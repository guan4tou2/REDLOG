// @vitest-environment jsdom
// C2.2: the tier overview opens a source's page or lands on its row.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, within } from '@testing-library/react'
import { CaptureTierOverview } from '../src/renderer/src/components/settings/CaptureTierOverview'
import en from '../src/renderer/src/i18n/en.json'

const t = (key: string, vars?: Record<string, string | number>): string => {
  let text = (en as Record<string, string>)[key] ?? key
  for (const [k, v] of Object.entries(vars ?? {})) text = text.replace(`{{${k}}}`, String(v))
  return text
}
afterEach(() => cleanup())

describe('CaptureTierOverview', () => {
  it('lists three tiers with their sources and lanes', () => {
    render(<CaptureTierOverview t={t} onOpenPage={() => undefined} onLandRow={() => undefined} />)
    expect(screen.getByTestId('capture-tiers').querySelectorAll('li')).toHaveLength(3)
    const core = screen.getByTestId('capture-tier-core')
    expect(within(core).getByRole('button', { name: 'Commands & terminal' })).toBeTruthy()
    expect(core.textContent).toContain('Timeline lanes: Shell, AI, Navigation, Network')
    expect(screen.getByTestId('capture-tier-advanced').textContent).toContain('Process, DNS')
  })

  it('opens the page for a source elsewhere, and lands on a row on this page', () => {
    const onOpenPage = vi.fn()
    const onLandRow = vi.fn()
    render(<CaptureTierOverview t={t} onOpenPage={onOpenPage} onLandRow={onLandRow} />)
    fireEvent.click(screen.getByTestId('capture-tier-source-http'))
    expect(onOpenPage).toHaveBeenLastCalledWith('browser')
    fireEvent.click(screen.getByTestId('capture-tier-source-process-monitor'))
    expect(onLandRow).toHaveBeenLastCalledWith('process-monitor')
    expect(onOpenPage).toHaveBeenCalledTimes(1)
  })
})
