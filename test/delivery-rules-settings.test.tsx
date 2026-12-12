// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ConfirmDialogContainer } from '../src/renderer/src/components/ConfirmDialog'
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
  const view = render(<I18nProvider><Group /><ConfirmDialogContainer /></I18nProvider>)
  return { listRules, removeRule, view }
}

async function openRemoveDialog(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: 'Remove rule' }))
  return await screen.findByRole('dialog', { name: 'Remove rule' })
}

afterEach(() => {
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
  ] as const)('requires acknowledgement before removing a $scope $action rule', async (rule, scope, consequence) => {
    const { removeRule, listRules } = mount(rule)
    listRules.mockResolvedValue([])
    const dialog = await openRemoveDialog()
    const confirm = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Remove rule' })
    expect(dialog.textContent).toContain(rule.match.pattern)
    expect(dialog.textContent).toContain(scope)
    expect(within(dialog).getByText(consequence)).toBeTruthy()
    expect(confirm.disabled).toBe(true)

    fireEvent.keyDown(window, { key: 'Enter' })
    expect(removeRule).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('checkbox'))
    expect(confirm.disabled).toBe(false)
    fireEvent.click(confirm)

    expect(await screen.findByText('No delivery rules')).toBeTruthy()
    expect(removeRule).toHaveBeenCalledExactlyOnceWith(rule.id, rule.scope)
  })

  it('keeps the exclusion when a checked confirmation is cancelled', async () => {
    const { removeRule } = mount(privateRule)
    const dialog = await openRemoveDialog()
    fireEvent.click(within(dialog).getByRole('checkbox'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText(privateRule.match.pattern)).toBeTruthy()
    expect(removeRule).not.toHaveBeenCalled()
  })

  it('keeps a rule visible and available to retry if its removal fails', async () => {
    const { removeRule } = mount(privateRule)
    removeRule.mockResolvedValue(false)
    const dialog = await openRemoveDialog()
    fireEvent.click(within(dialog).getByRole('checkbox'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove rule' }))

    expect((await screen.findByRole('alert')).textContent).toBe('Delivery rules could not be loaded or changed')
    expect(screen.getByText(privateRule.match.pattern)).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Remove rule' }).disabled).toBe(false)
  })

  it('does not remove a rule after the settings context closes', async () => {
    const { removeRule, view } = mount(privateRule)
    const dialog = await openRemoveDialog()
    view.rerender(<I18nProvider><ConfirmDialogContainer /></I18nProvider>)
    fireEvent.click(within(dialog).getByRole('checkbox'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove rule' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(removeRule).not.toHaveBeenCalled()
  })
})
