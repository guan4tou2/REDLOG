// @vitest-environment jsdom
//
// #588: creating a project used to ask for a name only, so the first scope an
// operator wrote meant leaving the flow for Settings. The card now takes the
// in-scope targets (and, folded away, the exclusions), through the same
// validator Settings uses, and sends them as the project's initial config.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ProjectPicker from '../src/renderer/src/components/ProjectPicker'
import { I18nProvider } from '../src/renderer/src/i18n'
import { resolveProfile } from '../src/core/profile-import'

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.localStorage.clear() })

function mount() {
  const create = vi.fn(async (name: string) => ({ id: 'new', name, createdAt: 1, lastOpened: 2, path: '/tmp/new', dbSize: 0 }))
  ;(window as unknown as { redlog: unknown }).redlog = {
    project: { list: async () => [], create, open: vi.fn(), delete: async () => true, rename: async () => ({ ok: true }), scopeSummaries: async () => ({}) },
    config: { importProfile: async () => ({ status: 'cancelled' }), get: async () => ({}), save: async () => true },
    ip: { getStatus: async () => ({ internalIP: null }) }
  }
  render(<I18nProvider><ProjectPicker onProjectOpen={vi.fn()} /></I18nProvider>)
  return { create }
}

async function openCard(name: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Create new project' }))
  fireEvent.change(screen.getByPlaceholderText('e.g. Client-Pentest-Q3'), { target: { value: name } })
  // Stitch 01: scope sits under "Advanced settings".
  fireEvent.click(screen.getByTestId('create-project-advanced'))
}

function addTo(label: string, text: string) {
  const field = screen.getByLabelText(label)
  fireEvent.change(field, { target: { value: text } })
  fireEvent.click(field.parentElement!.querySelector('button[aria-label="Add"]') as HTMLElement)
}

describe('create project with a scope', () => {
  it('sends the targets it was given as the initial scope', async () => {
    const { create } = mount()
    await openCard('Acme')
    addTo('Authorised targets (IP, CIDR, *.domain)', '10.0.0.0/24 *.acme.test')
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0][1]).toMatchObject({ scope: { targets: ['10.0.0.0/24', '*.acme.test'] } })
  })

  it('adds the targets of a paste, leaves its sentence in the box and says so once', async () => {
    const { create } = mount()
    await openCard('Acme')
    addTo('Authorised targets (IP, CIDR, *.domain)', '10.0.0.0/8\nTargets from the client: and so on\nweb01')
    const field = screen.getByLabelText('Authorised targets (IP, CIDR, *.domain)') as HTMLTextAreaElement
    expect(field.value).toBe('Targets from the client: and so on')
    expect(screen.getAllByTestId('list-field-prose')).toHaveLength(1)
    expect(screen.getByTestId('list-field-prose').textContent).toBe('1 line(s) look like text, not targets, and were left in the box. Put one target per line.')
    // The sentence is not a target: creating stops and keeps it in the box, as for a reject.
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))
    // And says so: the reject message beside it does, and a blocked create that
    // only says "left in the box" reads as if the project had been made.
    expect((await screen.findByTestId('create-project-residual-prose')).textContent).toContain('the project was not created')
    expect(create).not.toHaveBeenCalled()
  })

  it('says a refused create once: the create line replaces the field notice, and an edit clears it', async () => {
    mount()
    await openCard('Acme')
    addTo('Authorised targets (IP, CIDR, *.domain)', '10.0.0.0/8\nTargets from the client: and so on\nweb01')
    expect(screen.getByTestId('list-field-prose')).toBeTruthy()
    expect(screen.queryByTestId('create-project-residual-prose')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))
    expect(await screen.findByTestId('create-project-residual-prose')).toBeTruthy()
    expect(screen.queryByTestId('list-field-prose')).toBeNull()
    fireEvent.change(screen.getByLabelText('Authorised targets (IP, CIDR, *.domain)'), { target: { value: 'Targets from the client: and so on!' } })
    expect(screen.queryByTestId('create-project-residual-prose')).toBeNull()
    expect(screen.queryByTestId('list-field-prose')).toBeNull()
  })

  it('a rejected entry keeps both lines: one names the entry and the format, the other says the project was not created', async () => {
    mount()
    await openCard('Acme')
    addTo('Authorised targets (IP, CIDR, *.domain)', '10.0.0.0/33')
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))
    expect(await screen.findByTestId('create-project-residual')).toBeTruthy()
    expect(screen.getByTestId('list-field-rejected')).toBeTruthy()
  })

  it('rejects an entry that could never match, instead of saving a dead rule', async () => {
    const { create } = mount()
    await openCard('Acme')
    addTo('Authorised targets (IP, CIDR, *.domain)', '10.0.0.0/33')
    expect(await screen.findByTestId('list-field-rejected')).toBeTruthy()
    // Stitch 01: the reject is still in the box, so creating stops and names it
    // rather than dropping it.
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))
    expect(await screen.findByTestId('create-project-residual')).toBeTruthy()
    expect(create).not.toHaveBeenCalled()
  })

  it('keeps exclusions in the folded advanced section', async () => {
    const { create } = mount()
    await openCard('Acme')
    addTo('Excluded targets (never in scope)', '10.0.0.5')
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0][1]).toMatchObject({ scope: { excludeTargets: ['10.0.0.5'] } })
  })

  it('sends nothing when the scope is left empty (it stays "not decided yet")', async () => {
    const { create } = mount()
    await openCard('Acme')
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0][1]).toBeUndefined()
  })

  it('adds what was typed to an imported profile instead of replacing it', async () => {
    const create = vi.fn(async (name: string) => ({ id: 'n', name, createdAt: 1, lastOpened: 2, path: '/tmp/n', dbSize: 0 }))
    ;(window as unknown as { redlog: unknown }).redlog = {
      project: { list: async () => [], create, open: vi.fn(), delete: async () => true, rename: async () => ({ ok: true }), scopeSummaries: async () => ({}) },
      config: { importProfile: async () => {
        const r = resolveProfile({ version: 1, scope: { targets: ['10.1.0.0/16'] } })
        if (!r.ok) throw new Error('bad fixture')
        return { status: 'imported', profile: r.profile }
      }, get: async () => ({}), save: async () => true },
      ip: { getStatus: async () => ({ internalIP: null }) }
    }
    render(<I18nProvider><ProjectPicker onProjectOpen={vi.fn()} /></I18nProvider>)
    await openCard('Acme')
    fireEvent.click(screen.getByRole('button', { name: /Import Profile/ }))
    await screen.findByTestId('profile-applied')
    addTo('Authorised targets (IP, CIDR, *.domain)', '*.acme.test')
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect((create.mock.calls[0] as unknown[])[1]).toMatchObject({ scope: { targets: ['10.1.0.0/16', '*.acme.test'] } })
  })
  // #175: the proxy's scope file is read on the same button, and the card
  // says what did not come across rather than letting it look complete.
  it('imports a Burp scope, says it came from Burp and what was left out, and creates from it', async () => {
    const create = vi.fn(async (name: string) => ({ id: 'n', name, createdAt: 1, lastOpened: 2, path: '/tmp/n', dbSize: 0 }))
    ;(window as unknown as { redlog: unknown }).redlog = {
      project: { list: async () => [], create, open: vi.fn(), delete: async () => true, rename: async () => ({ ok: true }), scopeSummaries: async () => ({}) },
      config: { importProfile: async () => {
        const r = resolveProfile({ target: { scope: { advanced_mode: true, include: [
          { enabled: true, protocol: 'https', host: '^.*\\.acme\\.test$', port: '^443$', file: '' },
          { enabled: true, protocol: 'any', host: '^(a|b)\\.acme\\.test$', port: '', file: '' }
        ], exclude: [{ enabled: true, protocol: 'any', host: '^sso\\.acme\\.test$', port: '', file: '' }] } } })
        if (!r.ok) throw new Error('bad fixture')
        return { status: 'imported', profile: r.profile }
      }, get: async () => ({}), save: async () => true },
      ip: { getStatus: async () => ({ internalIP: null }) }
    }
    render(<I18nProvider><ProjectPicker onProjectOpen={vi.fn()} /></I18nProvider>)
    await openCard('Acme')
    fireEvent.click(screen.getByRole('button', { name: /Import Profile/ }))
    expect((await screen.findByTestId('profile-source')).textContent).toContain('Read from a Burp Suite scope.')
    expect(screen.getByTestId('profile-source-narrowed').textContent).toBe('1 rules also limited a protocol, port or path. RedLog scope is by host, so those limits were not imported.')
    expect(screen.getByTestId('profile-source-skipped').textContent).toBe('1 rules were left out because their host has no RedLog form: ^(a|b)\\.acme\\.test$')
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect((create.mock.calls[0] as unknown[])[1]).toEqual({ scope: { targets: ['*.acme.test'], excludeTargets: ['sso.acme.test'], scopeFile: null, personalDomains: [] } })
  })
})
