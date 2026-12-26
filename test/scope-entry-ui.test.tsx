// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ProjectPicker from '../src/renderer/src/components/ProjectPicker'
import ProjectSettings from '../src/renderer/src/components/settings/ProjectSettings'
import ScopePage from '../src/renderer/src/components/settings/ScopePage'
import { I18nProvider } from '../src/renderer/src/i18n'
import type { ConfigState } from '../src/renderer/src/components/settings/SettingsShared'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const projectConfig = (): ConfigState => ({
  engagement: { id: 'p1' }, operator: { id: 'op', name: 'Operator' },
  network: { whitelist: [], blacklist: [], checkInterval: 60 },
  scope: { targets: [], excludeTargets: [], scopeFile: '' }, screenshot: { quality: 80 }
}) as unknown as ConfigState

describe('scope and project identity entry', () => {
  // The create card no longer asks for scope or exclusions: Settings > Scope
  // owns them, and asking twice is asking twice
  // (docs/UIUX-STANDARD.md §25.2). What it still carries at create time
  // comes from an imported profile, covered in
  // test/project-picker-create-card.test.tsx.

  it('prefills a linked candidate but saves it only after an explicit add', () => {
    const setConfig = vi.fn()
    const config = { scope: { targets: [], excludeTargets: [], personalDomains: [], scopeFile: '' } } as unknown as ConfigState
    render(<I18nProvider><ScopePage config={config} setConfig={setConfig} candidate="api.example.test" t={key => key} /></I18nProvider>)
    const field = screen.getByDisplayValue('api.example.test')
    expect(setConfig).not.toHaveBeenCalled()
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
    expect(setConfig).toHaveBeenCalledOnce()
    expect(setConfig.mock.calls[0][0].scope.targets).toEqual(['api.example.test'])
  })

  it('renders an existing engagement ID as read-only', () => {
    // Its own bridge: this used to run on whatever the previous test left on
    // `window`, which is why removing that test broke this one.
    ;(window as unknown as { redlog: unknown }).redlog = {
      project: { active: async () => null, rename: vi.fn() }
    }
    const config = {
      engagement: { id: 'immutable-id' }, operator: { id: 'op', name: 'Operator' },
      network: { whitelist: [], blacklist: [], checkInterval: 60 },
      scope: { targets: [], excludeTargets: [], scopeFile: '' }, screenshot: { quality: 80 }
    } as ConfigState
    render(<I18nProvider><ProjectSettings config={config} setConfig={vi.fn()} /></I18nProvider>)
    const engagementId = screen.getAllByLabelText('ID')[0] as HTMLInputElement
    expect(engagementId.readOnly).toBe(true)
    expect(engagementId.value).toBe('immutable-id')
  })

  // One name: the project's. Settings used to edit a separate engagement.name
  // that only the Dashboard showed, while the title bar and the picker kept the
  // project name, so the two drifted apart.
  it('renames the project itself from Settings', async () => {
    const rename = vi.fn(async (_id: string, name: string) => ({ ok: true, name }))
    ;(window as unknown as { redlog: unknown }).redlog = {
      project: { active: async () => ({ id: 'p1', name: 'Old name', createdAt: 0 }), rename }
    }
    const renamed = vi.fn()
    window.addEventListener('redlog:project-renamed', renamed)
    const config = {
      engagement: { id: 'p1' }, operator: { id: 'op', name: 'Operator' },
      network: { whitelist: [], blacklist: [], checkInterval: 60 },
      scope: { targets: [], excludeTargets: [], scopeFile: '' }, screenshot: { quality: 80 }
    } as unknown as ConfigState
    render(<I18nProvider><ProjectSettings config={config} setConfig={vi.fn()} /></I18nProvider>)
    const name = await screen.findByDisplayValue('Old name')
    expect(name.getAttribute('maxlength')).toBe('120')
    fireEvent.change(name, { target: { value: 'New name' } })
    fireEvent.blur(name)
    await waitFor(() => expect(rename).toHaveBeenCalledWith('p1', 'New name'))
    expect(renamed).toHaveBeenCalledOnce()
    window.removeEventListener('redlog:project-renamed', renamed)
  })

  // A refused rename used to put the old name back in the field and say
  // nothing, so it read as "my typing was not kept". The typed name stays,
  // the field says it was not saved, and Retry sends it again.
  it('keeps the typed name and offers a retry when the rename is refused', async () => {
    const rename = vi.fn()
      .mockResolvedValueOnce({ ok: false, error: 'rename-refused' })
      .mockImplementationOnce(async (_id: string, name: string) => ({ ok: true, name }))
    ;(window as unknown as { redlog: unknown }).redlog = {
      project: { active: async () => ({ id: 'p1', name: 'Old name', createdAt: 0 }), rename }
    }
    const renamed = vi.fn()
    window.addEventListener('redlog:project-renamed', renamed)
    render(<I18nProvider><ProjectSettings config={projectConfig()} setConfig={vi.fn()} /></I18nProvider>)
    const name = await screen.findByDisplayValue('Old name')
    fireEvent.change(name, { target: { value: 'New name' } })
    fireEvent.blur(name)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect((name as HTMLInputElement).value).toBe('New name')
    expect(name.getAttribute('aria-invalid')).toBe('true')
    expect(renamed).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /retry|重試/i }))
    await waitFor(() => expect(rename).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(rename.mock.calls[1]).toEqual(['p1', 'New name'])
    expect(screen.getByRole('status').textContent).toMatch(/Project name saved|專案名稱已儲存/)
    expect(renamed).toHaveBeenCalledOnce()
    window.removeEventListener('redlog:project-renamed', renamed)
  })

  // Leaving the field again while a rename was in flight was skipped, and the
  // first answer then wrote its name over the newer one: the second edit was
  // dropped with nothing said.
  it('sends the newer name once a rename in flight returns, instead of dropping it', async () => {
    let finish: (v: { ok: boolean; name?: string }) => void = () => {}
    const rename = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
      .mockImplementationOnce(async (_id: string, name: string) => ({ ok: true, name }))
    ;(window as unknown as { redlog: unknown }).redlog = {
      project: { active: async () => ({ id: 'p1', name: 'Old name', createdAt: 0 }), rename }
    }
    render(<I18nProvider><ProjectSettings config={projectConfig()} setConfig={vi.fn()} /></I18nProvider>)
    const name = await screen.findByDisplayValue('Old name') as HTMLInputElement
    fireEvent.change(name, { target: { value: 'Second' } })
    fireEvent.blur(name)
    expect(screen.getByRole('status')).toBeTruthy()
    fireEvent.change(name, { target: { value: 'Third' } })
    fireEvent.blur(name)
    expect(rename).toHaveBeenCalledTimes(1)
    finish({ ok: true, name: 'Second' })
    await waitFor(() => expect(rename).toHaveBeenCalledTimes(2))
    expect(rename.mock.calls[1]).toEqual(['p1', 'Third'])
    await waitFor(() => expect(name.value).toBe('Third'))
  })

  it('reports a rename that throws instead of leaving it unhandled', async () => {
    const rename = vi.fn(async () => { throw new Error('index locked') })
    ;(window as unknown as { redlog: unknown }).redlog = {
      project: { active: async () => ({ id: 'p1', name: 'Old name', createdAt: 0 }), rename }
    }
    render(<I18nProvider><ProjectSettings config={projectConfig()} setConfig={vi.fn()} /></I18nProvider>)
    const name = await screen.findByDisplayValue('Old name')
    fireEvent.change(name, { target: { value: 'New name' } })
    fireEvent.blur(name)
    expect((await screen.findByRole('alert')).textContent).toContain('index locked')
    expect((name as HTMLInputElement).value).toBe('New name')
  })

  // A failed read of the open project left an empty name field that accepted
  // typing and then dropped it on blur.
  it('says the open project could not be read, and reads it again on retry', async () => {
    const active = vi.fn()
      .mockRejectedValueOnce(new Error('ipc down'))
      .mockResolvedValueOnce({ id: 'p1', name: 'Old name', createdAt: 0 })
    ;(window as unknown as { redlog: unknown }).redlog = { project: { active, rename: vi.fn() } }
    render(<I18nProvider><ProjectSettings config={projectConfig()} setConfig={vi.fn()} /></I18nProvider>)
    expect(await screen.findByRole('alert')).toBeTruthy()
    const nameField = screen.getAllByLabelText(/name|名稱/i)[0] as HTMLInputElement
    expect(nameField.readOnly).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /retry|重試/i }))
    expect(await screen.findByDisplayValue('Old name')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  // The operator ID is stamped on every event and names a signer, and a save
  // applies it to every source at once. Saved per keystroke, typing "bob"
  // with a pause made operators "b" and "bo" too; left blank, every capture
  // was refused. It is committed when the field is left, and never blank.
  it('commits the operator ID when the field is left, and never a blank one', () => {
    ;(window as unknown as { redlog: unknown }).redlog = {
      project: { active: async () => null, rename: vi.fn() }
    }
    const setConfig = vi.fn()
    const config = {
      engagement: { id: 'p1' }, operator: { id: 'op', name: 'Operator' },
      network: { whitelist: [], blacklist: [], checkInterval: 60 },
      scope: { targets: [], excludeTargets: [], scopeFile: '' }, screenshot: { quality: 80 }
    } as unknown as ConfigState
    render(<I18nProvider><ProjectSettings config={config} setConfig={setConfig} /></I18nProvider>)
    const operatorId = screen.getByDisplayValue('op') as HTMLInputElement
    fireEvent.change(operatorId, { target: { value: 'b' } })
    fireEvent.change(operatorId, { target: { value: 'bob ' } })
    expect(setConfig).not.toHaveBeenCalled()
    fireEvent.blur(operatorId)
    expect(setConfig).toHaveBeenCalledOnce()
    expect(setConfig.mock.calls[0][0].operator).toEqual({ id: 'bob', name: 'Operator' })

    setConfig.mockClear()
    // C3.2: a blank or unsafe id is refused with the reason, and the field
    // keeps what was typed; it is not put back to the old id unsaid.
    fireEvent.change(operatorId, { target: { value: '  ' } })
    fireEvent.blur(operatorId)
    expect(setConfig).not.toHaveBeenCalled()
    expect(operatorId.value).toBe('  ')
    expect(screen.getByRole('alert').textContent).toMatch(/Enter an operator ID/)
    fireEvent.change(operatorId, { target: { value: 'a/b' } })
    fireEvent.blur(operatorId)
    expect(setConfig).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(/cannot hold \/ or \\/)
  })

  // Spec 037 FR: scope is pasted, split on newline/comma/space, and every entry
  // is validated against the scope evaluator. The requirement moved here with
  // the field -- the create card stopped asking -- and an entry the evaluator
  // can never match must not be stored as a rule that silently never fires.
  it('splits pasted scope, keeps what the evaluator can match, names what it cannot', () => {
    const setConfig = vi.fn()
    const config = {
      engagement: { id: 'p1' }, operator: { id: 'op', name: 'Operator' },
      network: { whitelist: [], blacklist: [], checkInterval: 60 },
      scope: { targets: [], excludeTargets: [], personalDomains: [], scopeFile: '' },
      screenshot: { quality: 80 }
    } as unknown as ConfigState
    render(
      <I18nProvider>
        <ScopePage config={config} setConfig={setConfig} t={(k: string) => k} />
      </I18nProvider>
    )

    const field = screen.getAllByPlaceholderText('settings.targetsPlaceholder')[0]
    // a real newline in the paste, which is what the requirement names
    fireEvent.change(field, { target: { value: `10.10.11.0/24, *.corp.local
10.0.0.0/33 host:8080` } })
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })

    expect(setConfig).toHaveBeenCalledOnce()
    expect(setConfig.mock.calls[0][0].scope.targets).toEqual(['10.10.11.0/24', '*.corp.local'])

    // The rejects are named, and they stay in the box to be fixed in place.
    const alert = screen.getByTestId('list-field-rejected')
    expect(alert.textContent).toContain('10.0.0.0/33')
    expect(alert.textContent).toContain('host:8080')
    expect(alert.textContent).toContain('IP address, CIDR, hostname or *.domain')
    expect((field as HTMLInputElement).value).toBe('10.0.0.0/33 host:8080')
  })
  it('leaves a pasted sentence in the box with one notice and adds the rest', () => {
    const setConfig = vi.fn()
    const config = {
      engagement: { id: 'p1' }, operator: { id: 'op', name: 'Operator' },
      network: { whitelist: [], blacklist: [], checkInterval: 60 },
      scope: { targets: [], excludeTargets: [], personalDomains: [], scopeFile: '' },
      screenshot: { quality: 80 }
    } as unknown as ConfigState
    render(<I18nProvider><ScopePage config={config} setConfig={setConfig} t={(k: string) => k} /></I18nProvider>)
    const field = screen.getAllByPlaceholderText('settings.targetsPlaceholder')[0]
    fireEvent.change(field, { target: { value: '10.0.0.0/8\nTargets from the client: and so on\nweb01' } })
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
    expect(setConfig.mock.calls[0][0].scope.targets).toEqual(['10.0.0.0/8', 'web01'])
    expect((field as HTMLTextAreaElement).value).toBe('Targets from the client: and so on')
    expect(screen.getByTestId('list-field-prose').textContent).toBe('1 line(s) look like text, not targets, and were left in the box. Put one target per line.')
  })
})
