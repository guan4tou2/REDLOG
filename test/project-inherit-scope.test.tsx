// @vitest-environment jsdom
//
// #175: the second project should not mean typing the same exclusions and
// personal domains again. The dialog offers what the project opened last
// had, off until ticked, and never its targets.

import fs from 'fs'
import os from 'os'
import path from 'path'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ProjectPicker from '../src/renderer/src/components/ProjectPicker'
import { I18nProvider } from '../src/renderer/src/i18n'
import { readInheritableScope } from '../src/core/config'
import { inheritableFromLatest, type ProjectMeta } from '../src/core/project-manager'

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.localStorage.clear() })

describe('what a project can lend', () => {
  let dir: string
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-inherit-')) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))
  const config = (yaml: string): string => { fs.writeFileSync(path.join(dir, 'config.yaml'), yaml); return dir }

  it('is the exclusions and the personal domains beyond the defaults, never the targets', () => {
    expect(readInheritableScope(config('scope:\n  targets: [a.test]\n  excludeTargets: [sso.a.test]\n  personalDomains: [localhost, 127.0.0.0/8, me.example]\n')))
      .toEqual({ excludeTargets: ['sso.a.test'], personalDomains: ['me.example'] })
  })

  it('is nothing when there is nothing to lend, or the config cannot be read', () => {
    expect(readInheritableScope(config('scope:\n  targets: [a.test]\n  personalDomains: [localhost]\n'))).toBeNull()
    expect(readInheritableScope(config(': : not yaml ['))).toBeNull()
    expect(readInheritableScope(path.join(dir, 'missing'))).toBeNull()
  })

  it('comes from the project opened last and no other', () => {
    const meta = (id: string, lastOpened: number): ProjectMeta => ({ id, name: `P-${id}`, createdAt: 0, lastOpened, path: `/p/${id}` })
    const read = vi.fn((p: string) => (p === '/p/old' ? { excludeTargets: ['x.test'], personalDomains: [] } : null))
    expect(inheritableFromLatest([meta('old', 1), meta('new', 2)], read)).toBeNull()
    expect(read).toHaveBeenCalledTimes(1)
    expect(inheritableFromLatest([meta('old', 3), meta('new', 2)], read)).toEqual({ projectName: 'P-old', excludeTargets: ['x.test'], personalDomains: [] })
    expect(inheritableFromLatest([], read)).toBeNull()
  })
})

describe('the create dialog', () => {
  function mount(inheritable: unknown) {
    const create = vi.fn(async (name: string) => ({ id: 'n', name, createdAt: 1, lastOpened: 2, path: '/tmp/n', dbSize: 0 }))
    ;(window as unknown as { redlog: unknown }).redlog = {
      project: { list: async () => [], create, open: vi.fn(), delete: async () => true, rename: async () => ({ ok: true }), scopeSummaries: async () => ({}), inheritableScope: async () => inheritable },
      config: { importProfile: async () => ({ status: 'cancelled' }), get: async () => ({}), save: async () => true },
      ip: { getStatus: async () => ({ internalIP: null }) }
    }
    render(<I18nProvider><ProjectPicker onProjectOpen={vi.fn()} /></I18nProvider>)
    return { create }
  }
  async function open(name: string) {
    fireEvent.click(await screen.findByRole('button', { name: 'Create new project' }))
    fireEvent.change(screen.getByPlaceholderText('e.g. Client-Pentest-Q3'), { target: { value: name } })
  }
  const LENT = { projectName: 'Acme-Q2', excludeTargets: ['sso.acme.test', 'status.acme.test'], personalDomains: ['me.example'] }

  it('offers the last project, off, and creates without it unless ticked', async () => {
    const { create } = mount(LENT)
    await open('Acme-Q3')
    const offer = await screen.findByTestId('create-project-inherit')
    expect(offer.textContent).toContain('Use the exclusions and personal domains from Acme-Q2')
    expect(screen.getByTestId('create-project-inherit-detail').textContent).toBe('2 exclusions, 1 personal domains. Targets are not copied.')
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0][1]).toBeUndefined()
  })

  it('adds what it lends to what was typed, when ticked', async () => {
    const { create } = mount(LENT)
    await open('Acme-Q3')
    fireEvent.click(await screen.findByRole('checkbox'))
    fireEvent.click(screen.getByTestId('create-project-advanced'))
    const field = screen.getByLabelText('Authorised targets (IP, CIDR, *.domain)')
    fireEvent.change(field, { target: { value: '*.acme.test' } })
    fireEvent.click(field.parentElement!.querySelector('button[aria-label="Add"]') as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0][1]).toEqual({ scope: { targets: ['*.acme.test'], excludeTargets: ['sso.acme.test', 'status.acme.test'], personalDomains: ['me.example'] } })
  })

  it('offers nothing for the first project', async () => {
    mount(null)
    await open('First')
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.queryByTestId('create-project-inherit')).toBeNull()
  })
})
