// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ToastContainer, UNDO_MS } from '../src/renderer/src/components/Toast'
import DeliveryRulesGroup from '../src/renderer/src/components/settings/DeliveryRulesGroup'
import { I18nProvider, useI18n } from '../src/renderer/src/i18n'

type DeliveryApi = Window['redlog']['delivery']
type Rule = NonNullable<Awaited<ReturnType<DeliveryApi['listRules']>>>[number]
const privateRule: Rule = { id: 'private', scope: 'machine', action: 'withhold', match: { kind: 'host', pattern: 'private.example' } }
const projectRule: Rule = { id: 'project', scope: 'project', action: 'deliver', match: { kind: 'host', pattern: 'reports.example' } }

function Group(): JSX.Element {
  const { t } = useI18n()
  return <DeliveryRulesGroup t={t} />
}

function mount(rule: Rule) {
  localStorage.setItem('redlog-locale', 'en')
  const listRules = vi.fn<DeliveryApi['listRules']>().mockResolvedValue([rule])
  const removeRule = vi.fn<DeliveryApi['removeRule']>().mockResolvedValue(true)
  vi.stubGlobal('redlog', { delivery: { listRules, removeRule } })
  const view = render(<I18nProvider><Group /><ToastContainer /></I18nProvider>)
  return { listRules, removeRule, view }
}

// B9: removal is undone, not confirmed. The row goes at once and the removal
// is sent when the undo window closes.
async function removeNow(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: 'Remove rule' }))
}
const closeWindow = async (): Promise<void> => { await act(async () => { vi.advanceTimersByTime(UNDO_MS + 10) }) }

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('Delivery rules settings', () => {
  it('keeps the heading available and reports an unavailable rules list', async () => {
    localStorage.setItem('redlog-locale', 'en')
    vi.stubGlobal('redlog', { delivery: {} })
    render(<I18nProvider><Group /></I18nProvider>)

    expect(screen.getByText('Delivery rules').dataset.settingsKey).toBe('settings.deliveryRules')
    expect((await screen.findByRole('alert')).textContent).toBe('Delivery rules could not be loaded or changed')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it.each([
    [privateRule, 'All projects on this machine', 'Matching items may be included in future exports.'],
    [projectRule, 'This project', 'This rule will stop automatically approving matching items for future exports.']
  ] as const)('removes a $scope $action rule after the undo window, saying what it leads to', async (rule, scope, consequence) => {
    const { removeRule, listRules } = mount(rule)
    listRules.mockResolvedValue([])
    await screen.findByText(rule.match.pattern)
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await removeNow()
    expect(screen.queryByText(rule.match.pattern, { selector: 'li span' })).toBeNull()
    const note = screen.getByRole('status')
    expect(note.textContent).toContain(rule.match.pattern)
    expect(note.textContent).toContain(scope)
    expect(note.textContent).toContain(consequence)
    expect(removeRule).not.toHaveBeenCalled()
    await closeWindow()
    expect(removeRule).toHaveBeenCalledExactlyOnceWith(rule.id, rule.scope)
    expect(await screen.findByText('No delivery rules')).toBeTruthy()
  })

  it('keeps the rule when Undo is pressed, and never sends the removal', async () => {
    const { removeRule } = mount(privateRule)
    await screen.findByText(privateRule.match.pattern)
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await removeNow()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(screen.getByText(privateRule.match.pattern)).toBeTruthy()
    await closeWindow()
    expect(removeRule).not.toHaveBeenCalled()
  })

  it('shows the rule again, with a retry, if its removal fails', async () => {
    const { removeRule, listRules } = mount(privateRule)
    removeRule.mockResolvedValue(false)
    await screen.findByText(privateRule.match.pattern)
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await removeNow()
    listRules.mockResolvedValue([privateRule])
    await closeWindow()
    expect((await screen.findByRole('alert')).textContent).toBe('Delivery rules could not be loaded or changed')
    expect(screen.getByText(privateRule.match.pattern)).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Remove rule' }).disabled).toBe(false)
  })

  it('still sends a removal the operator made before leaving the page', async () => {
    const { removeRule, view } = mount(privateRule)
    await screen.findByText(privateRule.match.pattern)
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await removeNow()
    view.rerender(<I18nProvider><ToastContainer /></I18nProvider>)
    await closeWindow()
    expect(removeRule).toHaveBeenCalledExactlyOnceWith(privateRule.id, privateRule.scope)
  })
})
