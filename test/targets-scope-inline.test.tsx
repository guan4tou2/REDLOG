// @vitest-environment jsdom
//
// The scope rules are edited where they are shown (decision 2026-11-13, "範圍在目標頁"):
// each rule is a row that can be removed, one field adds, one line says what just
// happened with a way back. A save is a config.patch carrying the base this page
// read, so a write from elsewhere is refused, not overwritten.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { TargetsScopeHeader } from '../src/renderer/src/components/TargetsScopeHeader'
import { applyConfigPatch, type ConfigPatch, type ConfigSaveResult } from '../src/core/config-patch'

type Scope = { targets?: string[]; excludeTargets?: string[] }
let stored: { engagement: { id: string }; scope: Scope }
let patches: ConfigPatch[]
let failRead = false
let throwOnPatch = false
let intercept: (() => void) | null = null
let hold: Promise<void> | null = null

function install(scope: Scope): void {
  stored = { engagement: { id: 'eng' }, scope }
  patches = []
  failRead = false
  throwOnPatch = false
  intercept = null
  hold = null
  ;(window as unknown as { redlog: unknown }).redlog = {
    config: {
      get: vi.fn(async () => { if (failRead) throw new Error('unreadable'); return structuredClone(stored) }),
      patch: vi.fn(async (p: ConfigPatch): Promise<ConfigSaveResult> => {
        patches.push(structuredClone(p))
        if (hold) await hold
        if (throwOnPatch) throw new Error('ipc')
        if (intercept) { intercept(); intercept = null }
        const r = applyConfigPatch(stored, p.ops)
        if (r.conflicts.length > 0) return { ok: false, reason: 'conflict', conflicts: r.conflicts, config: structuredClone(stored), revision: 'r' }
        stored = r.config
        return { ok: true, config: structuredClone(stored), revision: 'r' }
      })
    },
    events: { aggregateTargets: async () => [], getCount: async () => 0, onNewBatch: () => () => {} },
    chain: { length: async () => 0 },
    loot: { getCount: async () => 0 },
    scope: { getObservationCount: async () => 0, isConfigured: async () => true }
  }
}
const noop = (): void => {}
const mount = (): void => { render(<I18nProvider><TargetsScopeHeader page="targets" onNavigate={noop} onOpenSettings={noop} /></I18nProvider>) }
const input = (): HTMLTextAreaElement => screen.getByPlaceholderText('Add to scope') as HTMLTextAreaElement
const enter = (text: string): void => {
  fireEvent.change(input(), { target: { value: text } })
  fireEvent.keyDown(input(), { key: 'Enter' })
}
const rules = (): string[] => screen.queryAllByTestId('scope-rule').map((r) => `${r.dataset.kind}:${r.dataset.rule}`)
const lastPatch = (): ConfigPatch => patches[patches.length - 1]
const paths = (p: ConfigPatch): string[] => p.ops.map((o) => o.path.join('.'))

beforeEach(() => { window.localStorage.setItem('redlog-locale', 'en') })
afterEach(() => { cleanup(); window.localStorage.clear(); vi.restoreAllMocks() })

describe('adding', () => {
  it('one entry goes to scope.targets and the rules read again', async () => {
    install({ targets: ['a.test'], excludeTargets: [] })
    mount()
    await screen.findByText('Scope rules are set')
    enter('10.10.10.0/24')
    expect(await screen.findByText('Added 1')).toBeTruthy()
    expect(stored.scope.targets).toEqual(['a.test', '10.10.10.0/24'])
    await waitFor(() => expect(rules()).toEqual(['allow:a.test', 'allow:10.10.10.0/24']))
    expect(input().value).toBe('')
  })

  it('a pasted list adds the valid entries and keeps the invalid one in the field with the message', async () => {
    install({ targets: [], excludeTargets: [] })
    mount()
    await screen.findByText('Scope is not set')
    enter('10.0.0.1, *.corp.test\n10.0.0.0/33')
    expect(await screen.findByText('Added 2')).toBeTruthy()
    expect(stored.scope.targets).toEqual(['10.0.0.1', '*.corp.test'])
    expect(input().value).toBe('10.0.0.0/33')
    expect(screen.getByTestId('list-field-rejected').textContent).toContain('10.0.0.0/33')
  })

  it('a pasted sentence stays in the field with one notice and the other lines are added', async () => {
    install({ targets: [], excludeTargets: [] })
    mount()
    await screen.findByText('Scope is not set')
    enter('10.0.0.0/8\nTargets from the client: and so on\nweb01')
    expect(await screen.findByText('Added 2')).toBeTruthy()
    expect(stored.scope.targets).toEqual(['10.0.0.0/8', 'web01'])
    expect(input().value).toBe('Targets from the client: and so on')
    expect(screen.getAllByTestId('list-field-prose')).toHaveLength(1)
    expect(screen.getByTestId('list-field-prose').textContent).toBe('1 line(s) look like text, not targets, and were left in the box. Put one target per line.')
  })

  it('an entry that begins with "!" is an exclusion', async () => {
    install({ targets: ['a.test'], excludeTargets: [] })
    mount()
    await screen.findByText('Scope rules are set')
    enter('!admin.a.test')
    await screen.findByText('Added 1')
    expect(stored.scope).toEqual({ targets: ['a.test'], excludeTargets: ['admin.a.test'] })
    expect(paths(lastPatch())).toEqual(['scope.excludeTargets'])
  })

  it('an entry already in the list is not added twice, and nothing is written', async () => {
    install({ targets: ['a.test'], excludeTargets: [] })
    mount()
    await screen.findByText('Scope rules are set')
    enter('a.test')
    await waitFor(() => expect(input().value).toBe(''))
    expect(patches).toHaveLength(0)
    expect(screen.queryByTestId('scope-rules-note')).toBeNull()
  })

  it('a list the file does not have yet is written with an absent base, not an empty one', async () => {
    install({})
    mount()
    await screen.findByText('Scope is not set')
    enter('a.test')
    await screen.findByText('Added 1')
    expect(stored.scope.targets).toEqual(['a.test'])
    expect(lastPatch().ops[0]).toMatchObject({ path: ['scope', 'targets'], baseAbsent: true })
  })
})

describe('removing and undoing', () => {
  it('removing a rule says so and leaves the other list alone', async () => {
    install({ targets: ['a.test', 'b.test'], excludeTargets: ['x.test'] })
    mount()
    await screen.findByText('Scope rules are set')
    fireEvent.click(screen.getByRole('button', { name: 'Remove a.test' }))
    expect(await screen.findByText('Removed a.test')).toBeTruthy()
    expect(stored.scope).toEqual({ targets: ['b.test'], excludeTargets: ['x.test'] })
    await waitFor(() => expect(rules()).toEqual(['allow:b.test', 'exclude:x.test']))
  })

  it('Undo puts both lists back exactly, once, and the line goes away', async () => {
    install({ targets: ['a.test', 'b.test'], excludeTargets: ['x.test'] })
    mount()
    await screen.findByText('Scope rules are set')
    enter('c.test !y.test')
    await screen.findByText('Added 2')
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(screen.queryByTestId('scope-rules-note')).toBeNull())
    expect(stored.scope).toEqual({ targets: ['a.test', 'b.test'], excludeTargets: ['x.test'] })
    await waitFor(() => expect(rules()).toEqual(['allow:a.test', 'allow:b.test', 'exclude:x.test']))
  })

  it('the line is about the last change only', async () => {
    install({ targets: ['a.test', 'b.test'], excludeTargets: [] })
    mount()
    await screen.findByText('Scope rules are set')
    fireEvent.click(screen.getByRole('button', { name: 'Remove a.test' }))
    await screen.findByText('Removed a.test')
    await waitFor(() => expect(rules()).toEqual(['allow:b.test']))
    fireEvent.click(screen.getByRole('button', { name: 'Remove b.test' }))
    await screen.findByText('Removed b.test')
    expect(screen.queryByText('Removed a.test')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(stored.scope.targets).toEqual(['b.test']))
  })
})

describe('saving', () => {
  it('the patch carries the base of each list it changes, and the project', async () => {
    install({ targets: ['a.test'], excludeTargets: ['x.test'] })
    mount()
    await screen.findByText('Scope rules are set')
    enter('b.test')
    await screen.findByText('Added 1')
    expect(lastPatch()).toEqual({ ops: [{ path: ['scope', 'targets'], value: ['a.test', 'b.test'], base: ['a.test'] }], expectProjectId: 'eng' })
  })

  it('a refused patch reads the rules again, says it was not saved, and keeps the text', async () => {
    install({ targets: ['a.test'], excludeTargets: [] })
    mount()
    await screen.findByText('Scope rules are set')
    const reads = (window.redlog.config.get as unknown as { mock: { calls: unknown[] } }).mock
    const before = reads.calls.length
    // Someone else (Settings, an observation's "add to scope") writes first.
    intercept = () => { stored = { ...stored, scope: { ...stored.scope, targets: ['a.test', 'elsewhere.test'] } } }
    enter('b.test')
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByTestId('scope-rules-note').textContent).toMatch(/^Not saved/)
    expect(screen.queryByText('Added 1')).toBeNull()
    expect(stored.scope.targets).toEqual(['a.test', 'elsewhere.test'])
    await waitFor(() => expect(rules()).toEqual(['allow:a.test', 'allow:elsewhere.test']))
    expect(reads.calls.length).toBeGreaterThan(before)
    expect(input().value).toBe('b.test')
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('a failed save keeps the text and says it was not saved', async () => {
    install({ targets: ['a.test'], excludeTargets: [] })
    mount()
    await screen.findByText('Scope rules are set')
    throwOnPatch = true
    enter('b.test')
    await waitFor(() => expect(screen.getByTestId('scope-rules-note').textContent).toMatch(/^Not saved/))
    expect(input().value).toBe('b.test')
    expect(rules()).toEqual(['allow:a.test'])
  })

  it('announces the save, so every reader of the rules reads them again', async () => {
    install({ targets: ['a.test'], excludeTargets: [] })
    mount()
    await screen.findByText('Scope rules are set')
    const saved = vi.fn()
    window.addEventListener('redlog:config-saved', saved)
    enter('b.test')
    await screen.findByText('Added 1')
    window.removeEventListener('redlog:config-saved', saved)
    expect(saved).toHaveBeenCalledTimes(1)
  })

  it('while a save is in flight the controls are disabled', async () => {
    install({ targets: ['a.test'], excludeTargets: [] })
    mount()
    await screen.findByText('Scope rules are set')
    let release = noop
    hold = new Promise<void>((resolve) => { release = resolve })
    enter('b.test')
    await waitFor(() => expect((screen.getByRole('button', { name: 'Remove a.test' }) as HTMLButtonElement).disabled).toBe(true))
    expect(input().readOnly).toBe(true)
    release()
    await screen.findByText('Added 1')
    expect((screen.getByRole('button', { name: 'Remove a.test' }) as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('states', () => {
  it('not set shows the input and no remove control', async () => {
    install({ targets: [], excludeTargets: [] })
    mount()
    expect(await screen.findByText('Scope is not set')).toBeTruthy()
    expect(input()).toBeTruthy()
    expect(screen.queryAllByRole('button', { name: /^Remove / })).toHaveLength(0)
  })

  it('unreadable shows neither the input nor remove controls, only the retry', async () => {
    install({ targets: ['a.test'], excludeTargets: [] })
    failRead = true
    mount()
    expect(await screen.findByText('Scope rules could not be read')).toBeTruthy()
    expect(screen.queryByPlaceholderText('Add to scope')).toBeNull()
    expect(screen.queryAllByRole('button', { name: /^Remove / })).toHaveLength(0)
    expect(screen.getByTestId('scope-context-retry')).toBeTruthy()
  })
})

describe('the cap', () => {
  it('seven rules show six and a button; the button shows all, and collapses again', async () => {
    install({ targets: ['1.test', '2.test', '3.test', '4.test', '5.test'], excludeTargets: ['x.test', 'y.test'] })
    mount()
    await screen.findByText('Scope rules are set')
    expect(screen.getAllByTestId('scope-rule')).toHaveLength(6)
    const more = screen.getByRole('button', { name: 'Show all 7' })
    fireEvent.click(more)
    expect(screen.getAllByTestId('scope-rule')).toHaveLength(7)
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(screen.getAllByTestId('scope-rule')).toHaveLength(6)
  })

  it('six rules need no button', async () => {
    install({ targets: ['1.test', '2.test', '3.test', '4.test', '5.test', '6.test'], excludeTargets: [] })
    mount()
    await screen.findByText('Scope rules are set')
    expect(screen.queryByTestId('scope-rules-more')).toBeNull()
    expect(within(screen.getByTestId('scope-context')).getAllByTestId('scope-rule')).toHaveLength(6)
  })
})
