// @vitest-environment jsdom
import { useState } from 'react'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor, within } from '@testing-library/react'
import type { ConfirmOpts } from '../src/renderer/src/components/ConfirmDialog'
import AgentsPanel from '../src/renderer/src/components/settings/AgentsPanel'

// #435: one source entry has to answer the whole question — installed here,
// recording for this project, what it reads, when it last delivered, and
// what to do when it is not. These tests pin the answers that used to live on
// three different screens, and the one action that resolves a changed scope.

const shown: ConfirmOpts[] = []
let answer = true

vi.mock('../src/renderer/src/components/ConfirmDialog', () => ({
  confirmGraded: (opts: ConfirmOpts) => { shown.push(opts); return Promise.resolve(answer) }
}))

const t = (key: string): string => key
let install: ReturnType<typeof vi.fn>
let remove: ReturnType<typeof vi.fn>
let catalog: ReturnType<typeof vi.fn>
let pick: ReturnType<typeof vi.fn>
let health: ReturnType<typeof vi.fn>
let saved: unknown
let openPlugins: ReturnType<typeof vi.fn>
const uninstalled = { agentKind: 'codex', pluginId: 'official-ai-codex', name: 'Codex', state: 'not-installed' }
const installed = { ...uninstalled, state: 'installed', installationId: 'receipt-1' }
function Harness() {
  const [config, setConfig] = useState({ engagement: { id: 'project-a' }, agentTailer: { sources: {} } })
  return <AgentsPanel t={t} config={config as never} setConfig={c => { saved = c; setConfig(c as never) }} onOpenPlugins={openPlugins} />
}
const healthSnapshot = (sources: unknown[]): unknown => ({
  verdict: 'healthy', hasRecorded: false, sources, lastEventAt: null, checkedAt: Date.now(), dbErrorTotal: 0, dbErrorFirstAt: null
})
beforeEach(() => {
  saved = undefined; shown.length = 0; answer = true; openPlugins = vi.fn()
  catalog = vi.fn(async () => [uninstalled]); install = vi.fn(async () => ({ ok: true, changed: true })); remove = vi.fn(async () => ({ ok: true, changed: true })); pick = vi.fn(async () => '/work/client')
  health = vi.fn(async () => healthSnapshot([]))
  ; (window as unknown as { redlog: unknown }).redlog = { plugins: { officialAgents: catalog, installOfficialAgent: install, uninstallOfficialAgent: remove, list: async () => [{ id: 'official-ai-codex', status: 'active' }] }, agents: { sessions: async () => [], sources: async () => [{ id: 'codex', label: 'Codex', root: '/h/.codex/sessions', detected: true }] }, hookConfig: { pickPath: pick }, capture: { health } }
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })
describe('AI optional installation settings', () => {
  it('shows an uninstalled integration without an activation checkbox', async () => {
    render(<Harness />); await screen.findByTestId('agent-install-codex')
    expect(screen.queryByTestId('agent-enabled-codex')).toBeNull(); expect(install).not.toHaveBeenCalled(); expect(saved).toBeUndefined()
  })
  it('says what the raw copy holds once an integration is installed, and not before', async () => {
    const { unmount } = render(<Harness />); await screen.findByTestId('agent-install-codex')
    expect(screen.queryByText('settings.agents.rawCopy')).toBeNull()
    unmount(); cleanup()
    catalog.mockResolvedValue([installed]); render(<Harness />)
    expect((await screen.findByTestId('agent-raw-copy')).textContent).toBe('settings.agents.rawCopy')
  })
  // Owner decision 2026-12-02: a not-installed row installs in place. #138 S2
  // (owner decision 2026-12-22): so do update, restore and removal.
  it('installs a not-installed integration from its own row, once, and does not authorise the project', async () => {
    render(<Harness />)
    const row = await screen.findByTestId('agent-source-codex')
    const button = within(row).getByTestId('agent-install-codex')
    expect(button.textContent).toBe('settings.agents.installCapture')
    expect(within(row).queryByTestId('agent-manage-codex')).toBeNull()
    fireEvent.click(button)
    await waitFor(() => expect(install).toHaveBeenCalledTimes(1))
    expect(install).toHaveBeenCalledWith('codex')
    expect(openPlugins).not.toHaveBeenCalled(); expect(remove).not.toHaveBeenCalled(); expect(saved).toBeUndefined(); expect(shown).toHaveLength(0)
  })
  it('is busy while the install runs and cannot be pressed twice', async () => {
    let finish: (r: unknown) => void = () => undefined
    install.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    render(<Harness />)
    const button = await screen.findByTestId('agent-install-codex') as HTMLButtonElement
    fireEvent.click(button)
    await waitFor(() => expect((screen.getByTestId('agent-install-codex') as HTMLButtonElement).disabled).toBe(true))
    fireEvent.click(screen.getByTestId('agent-install-codex'))
    expect(install).toHaveBeenCalledTimes(1)
    finish({ ok: true, changed: true, pluginId: 'official-ai-codex' })
    await waitFor(() => expect((screen.getByTestId('agent-install-codex') as HTMLButtonElement).disabled).toBe(false))
  })
  it('shows the installed controls in the same row once main reports it installed, with no remount', async () => {
    render(<Harness />)
    const button = await screen.findByTestId('agent-install-codex')
    catalog.mockResolvedValue([installed]) // what main says once the install has happened
    fireEvent.click(button)
    await screen.findByTestId('agent-add-path-codex')
    expect(screen.queryByTestId('agent-install-codex')).toBeNull()
    expect(screen.getByTestId('agent-enabled-codex')).toBeTruthy()
    expect((screen.getByTestId('agent-enabled-codex') as HTMLInputElement).checked).toBe(false)
    expect(saved).toBeUndefined()
  })
  it('says a refused install in the row and offers the button again', async () => {
    install.mockResolvedValue({ ok: false, error: 'disk full' })
    render(<Harness />)
    fireEvent.click(await screen.findByTestId('agent-install-codex'))
    const row = screen.getByTestId('agent-source-codex')
    await waitFor(() => expect(within(row).getByRole('alert').textContent).toContain('disk full'))
    expect(within(row).getByRole('alert').textContent).toContain('plugins.integration.installFailed')
    expect((within(row).getByTestId('agent-install-codex') as HTMLButtonElement).disabled).toBe(false)
  })
  it('says a thrown install in the row too', async () => {
    install.mockRejectedValue(new Error('ipc closed'))
    render(<Harness />)
    fireEvent.click(await screen.findByTestId('agent-install-codex'))
    const row = screen.getByTestId('agent-source-codex')
    await waitFor(() => expect(within(row).getByRole('alert').textContent).toContain('ipc closed'))
    expect((within(row).getByTestId('agent-install-codex') as HTMLButtonElement).disabled).toBe(false)
  })
  it('has no install button on an installed row', async () => {
    catalog.mockResolvedValue([installed]); render(<Harness />)
    await screen.findByTestId('agent-add-path-codex')
    expect(screen.queryByTestId('agent-install-codex')).toBeNull()
  })
  it('requires a project directory and explicitly binds activation to this installation', async () => {
    catalog.mockResolvedValue([installed]); render(<Harness />)
    const enable = await screen.findByTestId('agent-enabled-codex') as HTMLInputElement
    expect(enable.disabled).toBe(true)
    fireEvent.click(screen.getByTestId('agent-add-path-codex'))
    await waitFor(() => expect((screen.getByTestId('agent-enabled-codex') as HTMLInputElement).disabled).toBe(false))
    fireEvent.click(screen.getByTestId('agent-enabled-codex'))
    expect(saved).toMatchObject({ agentTailer: { sources: { codex: { enabled: true, workPaths: ['/work/client'], installationId: 'receipt-1', startedAt: expect.any(Number) } } } })
  })
  it('restores a disabled integration from its own row without authorizing the project', async () => {
    catalog.mockResolvedValue([installed])
    window.redlog.plugins.list = vi.fn().mockResolvedValue([{ id: 'official-ai-codex', status: 'disabled' }])
    render(<Harness />)
    const restore = await screen.findByTestId('agent-restore-codex')
    expect(restore.textContent).toBe('settings.agents.restoreCapture')
    expect(screen.queryByTestId('agent-manage-codex')).toBeNull()
    fireEvent.click(restore)
    await waitFor(() => expect(install).toHaveBeenCalledWith('codex'))
    expect(openPlugins).not.toHaveBeenCalled(); expect(saved).toBeUndefined(); expect(shown).toHaveLength(0)
    expect(screen.queryByTestId('agent-enabled-codex')).toBeNull()
  })
  // Reviewing what an integration may do is a decision made on the Plugins
  // page, with the permissions in view; the row does not make it.
  it.each(['needs-consent', 'hash-changed'])('leaves an integration waiting for review (%s) to the Plugins page', async (status) => {
    catalog.mockResolvedValue([installed])
    window.redlog.plugins.list = vi.fn().mockResolvedValue([{ id: 'official-ai-codex', status }])
    render(<Harness />)
    const manage = await screen.findByTestId('agent-manage-codex')
    expect(manage.textContent).toBe('settings.agents.manageOnPlugins')
    expect(screen.queryByTestId('agent-restore-codex')).toBeNull()
    fireEvent.click(manage)
    expect(openPlugins).toHaveBeenCalledWith('official-ai-codex')
    expect(install).not.toHaveBeenCalled(); expect(saved).toBeUndefined()
    expect(screen.queryByTestId('agent-enabled-codex')).toBeNull()
  })
  it('says why a conflicting integration was left alone and opens its folder, with nothing to install', async () => {
    const openFolder = vi.fn(async () => undefined)
    ;(window.redlog.plugins as unknown as { openFolder: unknown }).openFolder = openFolder
    catalog.mockResolvedValue([{ ...uninstalled, state: 'conflict', error: 'a folder RedLog did not create is in the way' }])
    render(<Harness />)
    const row = await screen.findByTestId('agent-source-codex')
    expect(within(row).getByRole('alert').textContent).toBe('a folder RedLog did not create is in the way')
    expect(within(row).getByText('plugins.integration.conflictHint')).toBeTruthy()
    fireEvent.click(within(row).getByTestId('agent-open-folder-codex'))
    expect(openFolder).toHaveBeenCalledTimes(1)
    expect(install).not.toHaveBeenCalled(); expect(openPlugins).not.toHaveBeenCalled()
  })
  it('stops recording and clears the activation boundary when the transcript source changes', async () => {
    catalog.mockResolvedValue([installed]); render(<Harness />)
    fireEvent.click(await screen.findByTestId('agent-add-path-codex'))
    await waitFor(() => expect((screen.getByTestId('agent-enabled-codex') as HTMLInputElement).disabled).toBe(false))
    fireEvent.click(screen.getByTestId('agent-enabled-codex'))
    pick.mockResolvedValueOnce('/custom/codex/sessions')
    fireEvent.click(screen.getByTestId('agent-source-path-codex'))
    await screen.findByTestId('agent-scope-changed-codex')
    expect(saved).toMatchObject({ agentTailer: { sources: { codex: { sourceRoot: '/custom/codex/sessions', enabled: false, startedAt: undefined, workPaths: ['/work/client'] } } } })
    expect((screen.getByTestId('agent-enabled-codex') as HTMLInputElement).checked).toBe(false)
  })
  it('makes a directory change visibly stop recording until the existing checkbox is explicitly enabled again', async () => {
    catalog.mockResolvedValue([installed])
    render(<Harness />)
    fireEvent.click(await screen.findByTestId('agent-add-path-codex'))
    await waitFor(() => expect((screen.getByTestId('agent-enabled-codex') as HTMLInputElement).disabled).toBe(false))
    fireEvent.click(screen.getByTestId('agent-enabled-codex'))
    pick.mockResolvedValueOnce('/work/second-client')
    fireEvent.click(screen.getByTestId('agent-add-path-codex'))
    // The source WAS recording, so the row names what happened — the scope
    // moved — instead of the generic "not recording" it shows for a source
    // that never started.
    await screen.findByText('settings.agents.scopeChanged')
    expect(saved).toMatchObject({ agentTailer: { sources: { codex: { enabled: false, workPaths: ['/work/client', '/work/second-client'] } } } })
    expect((screen.getByTestId('agent-enabled-codex') as HTMLInputElement).checked).toBe(false)
    expect(screen.getAllByRole('checkbox').filter(input => input.getAttribute('data-testid') === 'agent-enabled-codex')).toHaveLength(1)
    fireEvent.click(screen.getByTestId('agent-enabled-codex'))
    expect(saved).toMatchObject({ agentTailer: { sources: { codex: { enabled: true, installationId: 'receipt-1', startedAt: expect.any(Number) } } } })
    expect(screen.queryByText('settings.agents.scopeChanged')).toBeNull()
  })
  it('shows a source query error and offers retry instead of an empty list', async () => {
    catalog.mockRejectedValueOnce(new Error('permission denied')); render(<Harness />)
    expect((await screen.findByRole('alert')).textContent).toContain('permission denied')
    fireEvent.click(screen.getByText('common.retry')); await screen.findByTestId('agent-install-codex')
  })
  // #435: the scope moved under a source that was recording. The row has to
  // say THAT happened, not the generic "not recording" that reads the same
  // whether the source was never enabled or was just switched off — and the
  // one action that resolves it has to be on the same row.
  it('says the scope changed and turns the project checkbox into the confirming action', async () => {
    catalog.mockResolvedValue([installed])
    render(<Harness />)
    fireEvent.click(await screen.findByTestId('agent-add-path-codex'))
    await waitFor(() => expect((screen.getByTestId('agent-enabled-codex') as HTMLInputElement).disabled).toBe(false))
    fireEvent.click(screen.getByTestId('agent-enabled-codex'))
    expect(saved).toMatchObject({ agentTailer: { sources: { codex: { enabled: true } } } })
    pick.mockResolvedValueOnce('/work/second-client')
    fireEvent.click(screen.getByTestId('agent-add-path-codex'))
    await screen.findByText('settings.agents.scopeChanged')
    expect(saved).toMatchObject({ agentTailer: { sources: { codex: { enabled: false, scopeChangedAt: expect.any(Number) } } } })
    // One control, not two ways to do the same thing: the checkbox is the
    // action, and its label says what ticking it does.
    expect(screen.getAllByRole('checkbox').filter(input => input.getAttribute('data-testid') === 'agent-enabled-codex')).toHaveLength(1)
    expect(screen.getByText('settings.agents.confirmScope')).toBeTruthy()
    fireEvent.click(screen.getByTestId('agent-enabled-codex'))
    expect(saved).toMatchObject({ agentTailer: { sources: { codex: { enabled: true, startedAt: expect.any(Number) } } } })
    expect((saved as { agentTailer: { sources: { codex: { scopeChangedAt?: number } } } }).agentTailer.sources.codex.scopeChangedAt).toBeUndefined()
  })

  it('does not claim the scope changed when nothing was recording yet', async () => {
    catalog.mockResolvedValue([installed])
    render(<Harness />)
    fireEvent.click(await screen.findByTestId('agent-add-path-codex'))
    await waitFor(() => expect((screen.getByTestId('agent-enabled-codex') as HTMLInputElement).disabled).toBe(false))
    expect(screen.queryByText('settings.agents.scopeChanged')).toBeNull()
    expect((saved as { agentTailer: { sources: { codex: { scopeChangedAt?: number } } } }).agentTailer.sources.codex.scopeChangedAt).toBeUndefined()
  })

  it('reports when the source last delivered, and that it never has', async () => {
    catalog.mockResolvedValue([installed])
    health.mockResolvedValue(healthSnapshot([{ id: 'agent-codex', installed: true, enabled: true, lastEventAt: Date.now(), state: 'ready' }]))
    render(<Harness />)
    expect((await screen.findByTestId('source-last-agent-codex')).textContent).toContain('settings.source.lastReceived')
    health.mockResolvedValue(healthSnapshot([{ id: 'agent-codex', installed: true, enabled: true, lastEventAt: null, state: 'unset' }]))
    cleanup(); render(<Harness />)
    expect((await screen.findByTestId('source-last-agent-codex')).textContent).toContain('settings.source.neverReceived')
  })

  it('says nothing about a source that is off and has never delivered', async () => {
    catalog.mockResolvedValue([installed])
    health.mockResolvedValue(healthSnapshot([{ id: 'agent-codex', installed: true, enabled: false, lastEventAt: null, state: 'off' }]))
    render(<Harness />)
    await screen.findByTestId('agent-source-codex')
    expect(screen.queryByTestId('source-last-agent-codex')).toBeNull()
  })

  // #138 S2: removal is on the row, behind the dialog the Plugins page shows.
  it('removes an integration from its source settings only after the machine-wide dialog is accepted', async () => {
    catalog.mockResolvedValue([installed])
    render(<Harness />)
    expect(screen.queryByTestId('agent-manage-codex-details')).toBeNull()
    answer = false
    fireEvent.click(await screen.findByTestId('agent-remove-codex'))
    await waitFor(() => expect(shown).toHaveLength(1))
    expect(shown[0]).toMatchObject({
      title: 'settings.agents.removeTitle', message: 'settings.agents.removeWhy', level: 'plain',
      confirmLabel: 'settings.agents.removeConfirm', cancelLabel: 'common.cancel',
      consequences: ['settings.agents.removeStops', 'settings.agents.removeKeeps']
    })
    await Promise.resolve()
    expect(remove).not.toHaveBeenCalled()
    answer = true
    fireEvent.click(screen.getByTestId('agent-remove-codex'))
    await waitFor(() => expect(remove).toHaveBeenCalledWith('codex'))
    expect(shown).toHaveLength(2)
    expect(openPlugins).not.toHaveBeenCalled(); expect(saved).toBeUndefined()
  })
  it('says a refused removal on the row and leaves the integration as main reports it', async () => {
    catalog.mockResolvedValue([installed])
    remove.mockResolvedValue({ ok: false, error: 'the plugin folder is read-only' })
    render(<Harness />)
    fireEvent.click(await screen.findByTestId('agent-remove-codex'))
    const row = screen.getByTestId('agent-source-codex')
    await waitFor(() => expect(within(row).getByRole('alert').textContent).toBe('plugins.integration.removeFailed: the plugin folder is read-only'))
    expect(screen.getByTestId('agent-remove-codex')).toBeTruthy()
  })

  // UIUX audit: with the integration not installed, the row still said "start
  // the AI tool, then reopen this project" when the transcript folder was
  // missing — advice that records nothing, with no way to tell why. The folder
  // is a fact about the AI tool; whether it can be read is a fact about the
  // integration, and only the installed row has anything to do with it.
  it('does not tell an uninstalled integration to start the AI tool', async () => {
    catalog.mockResolvedValue([uninstalled])
    window.redlog.agents.sources = async () => [
      { id: 'codex', label: 'Codex', root: '/h/.codex/sessions', detected: false }
    ]
    render(<Harness />)
    const card = await screen.findByTestId('agent-source-codex')
    expect(screen.queryByTestId('agent-details-codex')).toBeNull()
  })

  it('keeps a missing transcript directory visible in source settings', async () => {
    catalog.mockResolvedValue([installed])
    window.redlog.agents.sources = async () => [
      { id: 'codex', label: 'Codex', root: '/h/.codex/sessions', detected: false }
    ]
    render(<Harness />)
    const card = await screen.findByTestId('agent-source-codex')
    expect(card.textContent).toContain('settings.agents.notDetected')
  })

  // WSL: the native picker on Windows cannot open \\wsl.localhost\... shares
  // (9P), so the operator can type a path. It must go through the same scope-
  // change path as a pick, and the same dedupe feedback.
  it('adds a manually typed working directory -- e.g. a WSL share the picker cannot open', async () => {
    catalog.mockResolvedValue([installed])
    render(<Harness />)
    fireEvent.change(await screen.findByTestId('agent-path-input-codex'), { target: { value: ' \\\\wsl.localhost\\Ubuntu\\home\\me ' } })
    fireEvent.click(screen.getByTestId('agent-path-add-codex'))
    await waitFor(() => expect((screen.getByTestId('agent-enabled-codex') as HTMLInputElement).disabled).toBe(false))
    expect(saved).toMatchObject({ agentTailer: { sources: { codex: { workPaths: ['\\\\wsl.localhost\\Ubuntu\\home\\me'] } } } })
  })
  it('says when a manually typed directory is already on the list', async () => {
    catalog.mockResolvedValue([installed])
    render(<Harness />)
    fireEvent.change(await screen.findByTestId('agent-path-input-codex'), { target: { value: '\\\\wsl.localhost\\Ubuntu\\home\\me' } })
    fireEvent.click(screen.getByTestId('agent-path-add-codex'))
    fireEvent.change(screen.getByTestId('agent-path-input-codex'), { target: { value: '\\\\wsl.localhost\\Ubuntu\\home\\me' } })
    fireEvent.click(screen.getByTestId('agent-path-add-codex'))
    expect((await screen.findByRole('alert')).textContent).toContain('settings.agents.pathAlreadyAdded')
  })
  it('accepts a manually typed transcript folder for the source root', async () => {
    catalog.mockResolvedValue([installed])
    render(<Harness />)
    fireEvent.click(await screen.findByTestId('agent-add-path-codex'))
    await waitFor(() => expect((screen.getByTestId('agent-enabled-codex') as HTMLInputElement).disabled).toBe(false))
    fireEvent.click(screen.getByTestId('agent-enabled-codex'))
    fireEvent.change(screen.getByTestId('agent-source-input-codex'), { target: { value: '\\\\wsl.localhost\\Ubuntu\\home\\me\\.codex\\sessions' } })
    fireEvent.click(screen.getByTestId('agent-source-apply-codex'))
    await screen.findByTestId('agent-scope-changed-codex')
    expect(saved).toMatchObject({ agentTailer: { sources: { codex: { sourceRoot: '\\\\wsl.localhost\\Ubuntu\\home\\me\\.codex\\sessions', enabled: false, startedAt: undefined } } } })
  })
})


it('stops only the selected conversation and reauthorizes it from now', async () => {
  catalog.mockResolvedValue([installed])
  window.redlog.agents.sessions = vi.fn(async () => [{ agentKind: 'codex', sessionId: 'session-a', cwd: '/work/client', recording: true }])
  render(<Harness />)
  fireEvent.click(await screen.findByTestId('agent-add-path-codex'))
  await waitFor(() => expect((screen.getByTestId('agent-enabled-codex') as HTMLInputElement).disabled).toBe(false))
  fireEvent.click(screen.getByTestId('agent-enabled-codex'))
  fireEvent.click(await screen.findByTestId('agent-session-session-a'))
  expect(saved).toMatchObject({ agentTailer: { sources: { codex: { enabled: true, excludedSessions: ['session-a'] } } } })
  fireEvent.click(await screen.findByTestId('agent-session-session-a'))
  expect(saved).toMatchObject({ agentTailer: { sources: { codex: { enabled: true, excludedSessions: [], sessionStarts: { 'session-a': expect.any(Number) } } } } })
})

it('applies an available update from the row without granting project permission', async () => {
  catalog.mockResolvedValue([{ ...installed, state: 'update-available' }])
  render(<Harness />)
  const update = await screen.findByTestId('agent-update-codex')
  expect(update.textContent).toBe('settings.agents.updateCapture')
  expect(screen.getByTestId('agent-remove-codex')).toBeTruthy()
  fireEvent.click(update)
  await waitFor(() => expect(install).toHaveBeenCalledWith('codex'))
  expect(openPlugins).not.toHaveBeenCalled()
  expect(saved).toBeUndefined()
  expect(screen.queryByTestId('agent-enabled-codex')).toBeNull()
})
