// @vitest-environment jsdom
//
// #176: a Burp or Caido scope imported on the Targets page. The preview shows
// what would be added and what would not; nothing is written until it is
// confirmed, and the write is the page's one save (config.patch, which records
// the scope version as any edit does).

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ScopeRulesEditor, type ScopeRulesRead } from '../src/renderer/src/components/ScopeRulesEditor'
import { I18nProvider } from '../src/renderer/src/i18n'
import { resolveProfile, type ProfileImportResult } from '../src/core/profile-import'
import { MAX_PROFILE_BYTES } from '../src/core/profile-file'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const caido = { name: 'acme', allowlist: ['acme.test', '*.acme.test', 'app?.acme.test', '10.0.0.5'], denylist: ['sso.acme.test'] }

function mount(result: ProfileImportResult, rules: Partial<ScopeRulesRead> = {}) {
  const patch = vi.fn(async (p: { ops: Array<{ path: string[]; value: unknown }> }) => {
    const scope: Record<string, unknown> = {}
    for (const op of p.ops) scope[op.path[1]] = op.value
    return { ok: true, config: { scope } }
  })
  const importProfile = vi.fn(async () => result)
  ;(window as unknown as { redlog: unknown }).redlog = { config: { patch, importProfile } }
  const read: ScopeRulesRead = { allow: ['10.0.0.5'], exclude: [], configured: true, projectId: 'p1', absent: { allow: false, exclude: false }, ...rules }
  render(<I18nProvider><ScopeRulesEditor rules={read} /></I18nProvider>)
  return { patch, importProfile }
}

const imported = (data: unknown): ProfileImportResult => {
  const r = resolveProfile(data)
  if (!r.ok) throw new Error('bad fixture')
  return { status: 'imported', profile: r.profile }
}

describe('importing a proxy scope on the Targets page', () => {
  it('previews, writes nothing until confirmed, then saves the merge through config.patch', async () => {
    const { patch, importProfile } = mount(imported(caido))
    fireEvent.click(screen.getByTestId('scope-import'))
    expect(importProfile).toHaveBeenCalledWith({ scopeOnly: true })
    await screen.findByTestId('scope-import-preview')
    expect(screen.getByTestId('scope-import-targets').textContent).toBe('Add to scope 2acme.test*.acme.test')
    expect(screen.getByTestId('scope-import-excludes').textContent).toBe('Add to exclusions 1sso.acme.test')
    expect(screen.getAllByTestId('scope-import-refused-rule').map((r) => r.textContent)).toEqual(['app?.acme.testPattern RedLog has no form for'])
    expect(screen.getByTestId('scope-import-already').textContent).toBe('1 already in the list')
    expect(patch).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('scope-import-confirm'))
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1))
    expect(patch.mock.calls[0][0]).toEqual({
      ops: [
        { path: ['scope', 'targets'], value: ['10.0.0.5', 'acme.test', '*.acme.test'], base: ['10.0.0.5'] },
        { path: ['scope', 'excludeTargets'], value: ['sso.acme.test'], base: [] }
      ],
      expectProjectId: 'p1'
    })
    expect((await screen.findByTestId('scope-rules-note')).textContent).toContain('Added 3')
    expect(screen.queryByTestId('scope-import-preview')).toBeNull()
  })

  it('cancelling writes nothing', async () => {
    const { patch } = mount(imported(caido))
    fireEvent.click(screen.getByTestId('scope-import'))
    fireEvent.click(await screen.findByTestId('scope-import-cancel'))
    expect(screen.queryByTestId('scope-import-preview')).toBeNull()
    expect(patch).not.toHaveBeenCalled()
  })

  it('with nothing new to add, offers no confirm', async () => {
    const { patch } = mount(imported({ allowlist: ['10.0.0.5', '*'], denylist: [] }))
    fireEvent.click(screen.getByTestId('scope-import'))
    await screen.findByTestId('scope-import-nothing')
    expect(screen.queryByTestId('scope-import-confirm')).toBeNull()
    expect(screen.getAllByTestId('scope-import-refused-rule').map((r) => r.dataset.reason)).toEqual(['anyHost'])
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(patch).not.toHaveBeenCalled()
  })

  it('shows a long list in part and says how many it left out', async () => {
    const allowlist = Array.from({ length: 120 }, (_, i) => `h${i}.acme.test`)
    mount(imported({ allowlist, denylist: [] }))
    fireEvent.click(screen.getByTestId('scope-import'))
    const list = await screen.findByTestId('scope-import-targets')
    expect(list.querySelectorAll('li')).toHaveLength(50)
    expect(list.textContent).toContain('70 more not shown')
    expect(screen.getByTestId('scope-import-confirm').textContent).toBe('Add 120')
  })

  it.each<[string, ProfileImportResult, string]>([
    ['too large', { status: 'failed', failure: { code: 'tooLarge', limit: MAX_PROFILE_BYTES } }, 'Scope rules not imported, the scope is unchanged. The file is larger than 4 MB.'],
    ['a RedLog profile', { status: 'failed', failure: { code: 'notScope' } }, 'Not imported. This is a RedLog profile; import it when creating a project.'],
    ['unparseable', { status: 'failed', failure: { code: 'parse', detail: 'Unexpected token' } }, 'Scope rules not imported, the scope is unchanged. The file is not valid JSON: Unexpected token'],
    ['not Burp or Caido', { status: 'failed', failure: { code: 'unknown', fields: ['x'] } }, 'Scope rules not imported, the scope is unchanged. The file is not a Burp Suite project options file or a Caido scope.']
  ])('names a file that is %s and writes nothing', async (_name, result, text) => {
    const { patch } = mount(result)
    fireEvent.click(screen.getByTestId('scope-import'))
    expect((await screen.findByRole('alert')).textContent).toBe(text)
    expect(screen.queryByTestId('scope-import-preview')).toBeNull()
    expect(patch).not.toHaveBeenCalled()
  })

  it('says nothing when the picker is cancelled', async () => {
    const { patch } = mount({ status: 'cancelled' })
    fireEvent.click(screen.getByTestId('scope-import'))
    await waitFor(() => expect((screen.getByTestId('scope-import') as HTMLButtonElement).disabled).toBe(false))
    expect(screen.queryByTestId('scope-rules-note')).toBeNull()
    expect(patch).not.toHaveBeenCalled()
  })
})
