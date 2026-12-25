// @vitest-environment jsdom
//
// ⌘K (UIUX-STANDARD §10). The palette replaced a whole sidebar page, so the
// things that page did — and the things it never did — both have to work here.

import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { CommandPalette } from '../src/renderer/src/components/CommandPalette'
import { applyDensity, DENSITY_KEY } from '../src/renderer/src/lib/density'
import { UI_SCALE_KEY } from '../src/renderer/src/lib/uiScale'
import { toast, toastUndo } from '../src/renderer/src/components/Toast'
import { isSettingControlKey, looksLikeLabel, paletteSettingsHits } from '../src/renderer/src/lib/paletteSettings'
import { searchSettings } from '../src/renderer/src/lib/settingsSearch'
import en from '../src/renderer/src/i18n/en.json'

vi.mock('../src/renderer/src/components/Toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/renderer/src/components/Toast')>()),
  toast: vi.fn(),
  toastUndo: vi.fn()
}))

vi.mock('../src/renderer/src/lib/leaveProject', () => ({ confirmLeaveProject: vi.fn(async () => true) }))

const bridge = {
  project: {
    list: vi.fn(async (): Promise<Array<{ id: string; name: string; lastOpened: number }>> => []),
    active: vi.fn(async (): Promise<{ id: string; name: string } | null> => null),
    open: vi.fn(async () => null)
  },
  events: {
    runQuery: vi.fn(async () => ({ items: [], hasMore: false, nextCursor: null })),
    distinctHosts: vi.fn(async () => [])
  },
  operators: { list: vi.fn(async () => [
    { id: 'op1', name: 'alice', isPrimary: true, createdAt: 0, revokedAt: null },
    { id: 'op2', name: 'bob', isPrimary: false, createdAt: 0, revokedAt: null },
    { id: 'op3', name: 'carol-revoked', isPrimary: false, createdAt: 0, revokedAt: 1 }
  ]) },
  recording: { toggle: vi.fn(async () => false) },
  screenshot: { capture: vi.fn(async () => null) }
}

beforeEach(() => {
  ;(window as unknown as { redlog: typeof bridge }).redlog = bridge
  vi.clearAllMocks()
  bridge.project.list.mockResolvedValue([])
  bridge.project.active.mockResolvedValue(null)
  bridge.project.open.mockResolvedValue(null)
  // clearAllMocks keeps queued once-implementations: a test that fails before
  // its search runs would hand its answer to the next test.
  bridge.events.runQuery.mockReset()
  bridge.events.runQuery.mockImplementation(async () => ({ items: [], hasMore: false, nextCursor: null }))
})
afterEach(() => {
  cleanup()
  // A test that fails between useFakeTimers() and useRealTimers() would
  // otherwise leave fake timers installed, and every later waitFor() would
  // hang to its timeout — failures that are about the leak, not the test.
  vi.useRealTimers()
})

function open(props: Partial<Parameters<typeof CommandPalette>[0]> = {}): {
  onNavigate: ReturnType<typeof vi.fn>
  onFilterTimeline: ReturnType<typeof vi.fn>
  onClose: ReturnType<typeof vi.fn>
  onJump: ReturnType<typeof vi.fn>
} {
  const onNavigate = vi.fn()
  const onFilterTimeline = vi.fn()
  const onJump = vi.fn()
  const onClose = vi.fn()
  render(
    <I18nProvider>
      <CommandPalette
        open
        onClose={onClose}
        onNavigate={onNavigate}
        onFilterTimeline={onFilterTimeline}
        onJump={onJump}
        onOpenEvent={vi.fn()}
        recording
        {...props}
      />
    </I18nProvider>
  )
  return { onNavigate, onFilterTimeline, onClose, onJump }
}

const type = (value: string): void => {
  fireEvent.change(screen.getByRole('combobox'), { target: { value } })
}

describe('command palette', () => {
  it('toggles the displayed density at large scale and can return to automatic without changing zoom', async () => {
    try {
      localStorage.setItem(UI_SCALE_KEY, '1.4')
      applyDensity('tight')
      open()
      type('density')
      expect(screen.queryByTitle(en['palette.densityAuto'])).toBeNull()
      fireEvent.click(await screen.findByTitle(en['palette.densityComfortable']))
      expect(document.documentElement.dataset.density).toBeUndefined()
      expect(localStorage.getItem(DENSITY_KEY)).toBe('comfortable')
      cleanup()
      open()
      type('density')
      fireEvent.click(await screen.findByTitle(en['palette.densityAuto']))
      expect(document.documentElement.dataset.density).toBe('tight')
      expect(localStorage.getItem(DENSITY_KEY)).toBeNull()
      expect(localStorage.getItem(UI_SCALE_KEY)).toBe('1.4')
    } finally {
      applyDensity('comfortable')
      localStorage.removeItem(UI_SCALE_KEY)
      localStorage.removeItem(DENSITY_KEY)
    }
  })

  it.each([true, false])('updates the workspace only if a failed switch closed the old project (closed=%s)', async (closed) => {
    const current = { id: 'a', name: 'project-a' }
    // The first read is the palette's own, taken when it opens; the next two are the switch's.
    bridge.project.active.mockResolvedValueOnce(current).mockResolvedValueOnce(current).mockResolvedValueOnce(closed ? null : current)
    bridge.project.list.mockResolvedValue([{ id: 'b', name: 'project-b', lastOpened: 1 }])
    bridge.project.open.mockRejectedValueOnce(new Error('database unavailable'))
    const onProjectClosed = vi.fn()
    open({ onProjectClosed })
    fireEvent.click(await screen.findByText('project-b'))
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ type: 'error', detail: 'database unavailable' })))
    expect(onProjectClosed).toHaveBeenCalledTimes(closed ? 1 : 0)
  })

  it('lists every view with its number, so the shortcut is learnable from here', async () => {
    open()
    const options = await screen.findAllByRole('option')
    expect(options.length).toBeGreaterThan(9)
    // The numbers are the point: the palette teaches the chord while being
    // used. Asserted without the glyph — under jsdom there is no preload
    // bridge, so `lib/platform` correctly answers "not a Mac" and the hints
    // read `Ctrl+N`. Pinning `⌘` here would only pin the test machine.
    const hints = options
      .map((o) => o.querySelector('.font-mono')?.textContent ?? '')
      .filter(Boolean)
    expect(hints.filter((h) => /(?:⌘|Ctrl\+)1$/.test(h))).toHaveLength(1)
    // UI v2: Settings is ⌘, (⌘9 still works and is not advertised twice);
    // ⌘1 is the recording status, so the overview row does not claim it.
    expect(hints.filter((h) => /(?:⌘|Ctrl\+),$/.test(h))).toHaveLength(1)
    expect(screen.getByText('Capture status').closest('[role="option"]')?.textContent).toMatch(/(?:⌘|Ctrl\+)1/)
    const loot = screen.getByText('Loot').closest('[role="option"]')
    expect(loot?.textContent).not.toMatch(/(?:⌘|Ctrl\+)\d/)
  })

  it('offers a read-only project nothing that writes (spec §10.2)', async () => {
    open({ readOnly: true, recording: false })
    await screen.findAllByRole('option')
    const ids = [...document.querySelectorAll('[data-command-id]')].map((o) => o.getAttribute('data-command-id'))
    for (const id of ['action:screenshot', 'action:addArtifact', 'action:marker', 'action:recording', 'action:launchBrowser', 'nav:terminal']) expect(ids, id).not.toContain(id)
    expect(ids).toContain('action:captureStatus')
  })

  // The status bar, ⌘. and this palette all pause and resume recording, with
  // three kinds of feedback — and this one gave none: a failed toggle was
  // swallowed, so the operator could believe capture had paused.
  it('reports a failed recording toggle, like the status bar', async () => {
    bridge.recording.toggle.mockRejectedValueOnce(new Error('main did not apply it'))
    open({ recording: true })
    fireEvent.click(await screen.findByText(/pause recording/i))
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Couldn't change recording state", expect.objectContaining({ type: 'error' })))
  })

  it('offers the status bar’s undo after pausing', async () => {
    open({ recording: true })
    fireEvent.click(await screen.findByText(/pause recording/i))
    await waitFor(() => expect(toastUndo).toHaveBeenCalledWith('Recording paused', expect.any(Function), expect.objectContaining({ type: 'warning' })))
  })

  // A manual capture returns null when nothing new was stored — the screen
  // matched the last capture, or capturing failed. Neither is "captured".
  it('does not report a screenshot that was not saved', async () => {
    open()
    fireEvent.click(await screen.findByText('Capture Now'))
    await waitFor(() => expect(toast).toHaveBeenCalled())
    expect(toast).not.toHaveBeenCalledWith('Screenshot captured', 'success')
  })

  // Constitution IV: the palette shows the newest 40 matches. When the store has
  // more, the list must say it is a subset rather than read as the answer.
  it('says when its event matches are only the newest ones', async () => {
    bridge.events.runQuery.mockResolvedValueOnce({
      items: [{ id: 'e1', timestamp: 1, agentType: 'shell', data: { command: 'nmap -sV' } }],
      hasMore: true, nextCursor: 'more'
    } as never)
    open()
    type('nmap')
    expect(await screen.findByTestId('palette-search-subset')).toBeTruthy()
  })

  // With nothing typed the menu leads with actions, so Enter runs the first one;
  // a page is one query away. That first one must be harmless: ⌘K then Enter
  // once paused capture (owner, 2026-11-19).
  it('runs the highlighted row and closes on Enter, and that row does not pause capture', async () => {
    const { onNavigate, onClose } = open({ recording: true })
    await screen.findAllByRole('option')
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' })
    await waitFor(() => expect(bridge.screenshot.capture).toHaveBeenCalledOnce())
    expect(bridge.recording.toggle).not.toHaveBeenCalled()
    expect(onNavigate).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it.each([[true, /pause recording/i], [false, /resume recording/i]])('lists the recording entry after the screenshot and artifact actions, still with its chord (recording=%s)', async (recording, name) => {
    open({ recording })
    const rows = await screen.findAllByRole('option')
    const at = (re: RegExp): number => rows.findIndex((r) => re.test(r.textContent ?? ''))
    expect(at(/capture now/i)).toBeGreaterThanOrEqual(0)
    expect(at(/add evidence file/i)).toBeGreaterThanOrEqual(0)
    expect(at(name)).toBeGreaterThan(at(/capture now/i))
    expect(at(name)).toBeGreaterThan(at(/add evidence file/i))
    expect(rows[0]?.textContent).not.toMatch(name)
    expect(rows[at(name)]?.textContent).toMatch(/(?:⌘|Ctrl\+)\./)
    cleanup()
    open({ recording })
    type('recording')
    expect((await screen.findAllByRole('option'))[0]?.textContent).toMatch(name)
  })

  it('navigates to a page picked by name', async () => {
    const { onNavigate, onClose } = open()
    type('loot')
    await screen.findAllByRole('option')
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' })
    expect(onNavigate).toHaveBeenCalledWith('loot')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('still reaches the Screens view by name now that the sidebar row opens the Evidence page', async () => {
    const { onNavigate } = open()
    type('screens')
    await screen.findAllByRole('option')
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' })
    expect(onNavigate).toHaveBeenCalledWith('screenshots')
  })

  it('filters as you type and reports an honest miss', async () => {
    open()
    type('zzzznotathing')
    await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0))
    // Said once the event search has answered for this query, not before.
    expect(await screen.findByText(/zzzznotathing/)).toBeTruthy()
  })

  it('waits before hitting the database, and not at all for one character', async () => {
    vi.useFakeTimers()
    open()
    type('a')
    await act(async () => { vi.advanceTimersByTime(500) })
    expect(bridge.events.runQuery, 'one character is not a search').not.toHaveBeenCalled()

    type('adm')
    expect(bridge.events.runQuery, 'not on the keystroke').not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(200) })
    expect(bridge.events.runQuery).toHaveBeenCalledTimes(1)
    const req = bridge.events.runQuery.mock.calls[0][0] as { parsed: { text: string }; limit: number }
    expect(req.parsed.text).toBe('adm')
    expect(req.limit).toBe(40)
    vi.useRealTimers()
  })

  // Spec 026: the palette is one of the places an investigation starts, so it
  // answers the same query language Search and the Transcript do.
  it('sends an identifier as a condition, like Search and the Transcript', async () => {
    vi.useFakeTimers()
    open()
    type('session:S1')
    await act(async () => { vi.advanceTimersByTime(200) })
    const req = bridge.events.runQuery.mock.calls[0][0] as { parsed: { conditions: unknown[]; text: string } }
    expect(req.parsed.conditions).toEqual([{ field: 'session', value: 'S1' }])
    expect(req.parsed.text).toBe('')
    vi.useRealTimers()
  })

  it('says the search failed rather than that nothing matched', async () => {
    bridge.events.runQuery.mockRejectedValueOnce(new Error('database is locked'))
    vi.useFakeTimers()
    open()
    type('admin')
    await act(async () => { vi.advanceTimersByTime(200) })
    vi.useRealTimers()
    expect(await screen.findByTestId('palette-search-failed')).toBeTruthy()
    // "No matches for admin" would be a claim about the engagement the palette
    // could not make — the query never answered.
    expect(screen.queryByText(/no matches/i)).toBeNull()
  })

  // The event search waits 140 ms and then waits on the store. Until it has
  // answered for this query, an empty list is not "nothing matches".
  it('does not say nothing matches before the event search has answered', async () => {
    let answer: (v: unknown) => void = () => {}
    bridge.events.runQuery.mockImplementationOnce(() => new Promise((r) => { answer = r }) as never)
    vi.useFakeTimers()
    open()
    type('zzzznotathing')
    await act(async () => { vi.advanceTimersByTime(50) })
    expect(screen.queryByText(/Nothing matches/), 'inside the debounce').toBeNull()
    await act(async () => { vi.advanceTimersByTime(200) })
    expect(bridge.events.runQuery).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/Nothing matches/), 'while the store has not answered').toBeNull()
    await act(async () => { answer({ items: [], hasMore: false, nextCursor: null }) })
    vi.useRealTimers()
    expect(screen.getByText(/Nothing matches/)).toBeTruthy()
  })

  it('lists only events found for the current query', async () => {
    bridge.events.runQuery.mockResolvedValueOnce({
      items: [{ id: 'e1', timestamp: 1, agentType: 'shell', data: { command: 'nmap -sV' } }],
      hasMore: true, nextCursor: 'more'
    } as never)
    let answer: (v: unknown) => void = () => {}
    bridge.events.runQuery.mockImplementationOnce(() => new Promise((r) => { answer = r }) as never)
    vi.useFakeTimers()
    open()
    type('nmap')
    await act(async () => { vi.advanceTimersByTime(200) })
    expect(screen.getByText('nmap -sV')).toBeTruthy()
    type('gobuster')
    expect(screen.queryByText('nmap -sV'), 'the last query’s events under the new one').toBeNull()
    expect(screen.queryByTestId('palette-search-subset'), 'the last query’s subset notice').toBeNull()
    await act(async () => { vi.advanceTimersByTime(200) })
    await act(async () => { answer({ items: [{ id: 'e2', timestamp: 2, agentType: 'shell', data: { command: 'gobuster dir' } }], hasMore: false, nextCursor: null }) })
    vi.useRealTimers()
    expect(screen.getByText('gobuster dir')).toBeTruthy()
    expect(screen.queryByText('nmap -sV')).toBeNull()
  })

  it('drops an answer that arrives after a newer query was sent', async () => {
    const answers: Array<(v: unknown) => void> = []
    bridge.events.runQuery.mockImplementation(() => new Promise((r) => { answers.push(r) }) as never)
    vi.useFakeTimers()
    open()
    type('nmap')
    await act(async () => { vi.advanceTimersByTime(200) })
    type('gobuster')
    await act(async () => { vi.advanceTimersByTime(200) })
    expect(answers).toHaveLength(2)
    await act(async () => { answers[1]({ items: [{ id: 'e2', timestamp: 2, agentType: 'shell', data: { command: 'gobuster dir' } }], hasMore: false, nextCursor: null }) })
    await act(async () => { answers[0]({ items: [{ id: 'e1', timestamp: 1, agentType: 'shell', data: { command: 'nmap -sV' } }], hasMore: true, nextCursor: 'more' }) })
    vi.useRealTimers()
    expect(screen.queryByText('nmap -sV'), 'the older answer replaced the newer one').toBeNull()
    expect(screen.queryByTestId('palette-search-subset')).toBeNull()
    expect(screen.getByText('gobuster dir')).toBeTruthy()
  })

  it('does not run a half-typed condition, and says why', async () => {
    vi.useFakeTimers()
    open()
    type('session:')
    await act(async () => { vi.advanceTimersByTime(500) })
    vi.useRealTimers()
    expect(bridge.events.runQuery).not.toHaveBeenCalled()
    expect(await screen.findByTestId('palette-search-unparsable')).toBeTruthy()
  })

  it('starts empty every time it opens', async () => {
    // A palette that remembers last time's query makes the operator delete
    // something before they can type.
    const { onClose } = open()
    type('leftover')
    expect((screen.getByRole('combobox') as HTMLInputElement).value).toBe('leftover')
    cleanup()
    void onClose
    open()
    expect((screen.getByRole('combobox') as HTMLInputElement).value).toBe('')
  })

  it('closes on Escape', async () => {
    const { onClose } = open()
    await screen.findAllByRole('option')
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('offers pause or resume to match the current state', async () => {
    open({ recording: true })
    expect(await screen.findByText(/pause recording/i)).toBeTruthy()
    cleanup()
    open({ recording: false })
    expect(await screen.findByText(/resume recording/i)).toBeTruthy()
  })
})

describe('operator search', () => {
  it('offers live operators and filters the timeline to one', async () => {
    // §10 lists operator among what ⌘K covers, and it needs no aggregation and
    // no loaded timeline — `operators:list` is a plain registry read.
    const { onNavigate, onFilterTimeline } = open()
    type('alice')
    const option = await screen.findByRole('option')
    expect(option.textContent).toMatch(/alice/)

    const dispatched: string[] = []
    for (const name of ['redlog:filter-operator', 'redlog:filter-host']) window.addEventListener(name, () => dispatched.push(name))
    fireEvent.click(option)
    // The recorded operator id, which the Timeline reads as `operator:op1`
    // (spec 038); a display name can change and the text index never held it.
    // One call that both moves and filters: the palette no longer moves first
    // and sends an event a tick later, which a Timeline not mounted yet missed
    // (#153).
    expect(onFilterTimeline).toHaveBeenCalledWith({ kind: 'operator', value: 'op1' })
    expect(onNavigate).not.toHaveBeenCalled()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(dispatched).toEqual([])
  })

  it('filters the timeline to a host the same way', async () => {
    bridge.events.distinctHosts.mockResolvedValue([{ host: '10.0.0.5:8080', count: 3 }] as never)
    const { onFilterTimeline } = open()
    type('10.0.0.5')
    fireEvent.click(await screen.findByRole('option'))
    expect(onFilterTimeline).toHaveBeenCalledWith({ kind: 'host', value: '10.0.0.5:8080' })
  })

  it('leaves revoked operators out', async () => {
    // A revoked key cannot produce new events, so offering it as a filter
    // promises a view that can only ever shrink.
    open()
    type('carol')
    await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0))
  })

  it('does not offer the open project as a switch target', async () => {
    bridge.project.active.mockResolvedValue({ id: 'a', name: 'project-a' })
    bridge.project.list.mockResolvedValue([
      { id: 'a', name: 'project-a', lastOpened: 2 },
      { id: 'b', name: 'project-b', lastOpened: 1 }
    ])
    open()
    expect(await screen.findByText('project-b')).toBeTruthy()
    expect(screen.queryByText('project-a')).toBeNull()
  })

  it('ignores Enter, Escape and the arrows while an input method composes', async () => {
    const { onNavigate, onClose } = open()
    const box = screen.getByRole('combobox')
    await screen.findAllByRole('option')
    for (const key of ['Enter', 'Escape', 'ArrowDown']) {
      fireEvent.keyDown(box, { key, isComposing: true })
      fireEvent.keyDown(box, { key, keyCode: 229 })
    }
    expect(onNavigate).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

const kinds = (): string[] => screen.queryAllByRole('option').map((o) => o.getAttribute('data-kind') ?? '')
const t = (k: string): string => (en as Record<string, string>)[k] ?? k

// A result is one line: where | what | key. Section headings and per-row icons
// went; the "where" is a quiet column on the row itself.
describe('one line per result', () => {
  it('has no section headings and no per-row icon', async () => {
    bridge.project.list.mockResolvedValue([{ id: 'b', name: 'project-b', lastOpened: Date.now() }])
    open()
    const options = await screen.findAllByRole('option')
    expect(screen.getByRole('listbox').querySelectorAll('svg'), 'icons inside the list').toHaveLength(0)
    // Every row names its kind in its own line.
    for (const o of options) expect(o.querySelector('[data-testid="palette-where"]')?.textContent, o.textContent ?? '').toBeTruthy()
    expect(screen.queryByText('Go to')).toBeNull()
  })

  // t16j polish: the list is driven from the field, and the mouse takes the
  // selection only when it moves.
  it('keeps the selection where the keys put it when the list scrolls under a resting pointer', async () => {
    open()
    const options = await screen.findAllByRole('option')
    fireEvent.mouseMove(options[1], { clientX: 40, clientY: 100 })
    expect(options[1].getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' })
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' })
    expect(screen.getAllByRole('option')[3].getAttribute('aria-selected')).toBe('true')
    // The scroll moves another row under the same point: same coordinates.
    fireEvent.mouseMove(screen.getAllByRole('option')[2], { clientX: 40, clientY: 100 })
    expect(screen.getAllByRole('option')[3].getAttribute('aria-selected')).toBe('true')
    // A real move does select.
    fireEvent.mouseMove(screen.getAllByRole('option')[2], { clientX: 40, clientY: 130 })
    expect(screen.getAllByRole('option')[2].getAttribute('aria-selected')).toBe('true')
  })

  it('keeps focus in the field: rows are not tab stops and a press does not take focus', async () => {
    open()
    const options = await screen.findAllByRole('option')
    for (const o of options) expect(o.getAttribute('tabindex')).toBe('-1')
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    options[0].dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
  })

  it('draws a hairline between kinds and none inside one', async () => {
    bridge.project.list.mockResolvedValue([{ id: 'b', name: 'project-b', lastOpened: Date.now() }])
    open()
    await screen.findByText('project-b')
    const seen = kinds()
    const changes = seen.filter((k, i) => i > 0 && k !== seen[i - 1]).length
    expect(changes).toBeGreaterThan(0)
    expect(screen.getAllByTestId('palette-separator')).toHaveLength(changes)
    expect(screen.getAllByTestId('palette-separator').every((s) => s.getAttribute('aria-hidden') === 'true')).toBe(true)
  })

  it('names its keys along the bottom, hidden from assistive technology', async () => {
    open()
    const row = await screen.findByTestId('palette-keys')
    expect(row.textContent).toMatch(/move.*open.*close|移動.*開啟.*關閉/)
    expect(row.querySelectorAll('kbd[aria-hidden="true"]').length).toBe(4)
  })

  it('never lists a kind twice, whatever the scores', async () => {
    bridge.project.list.mockResolvedValue([{ id: 'b', name: 'timeline project', lastOpened: Date.now() }])
    bridge.events.distinctHosts.mockResolvedValue([{ host: 'time.example.com', count: 3 }] as never)
    open()
    // "time" is a substring of a page, an action's neighbour, a project and a host,
    // each at a different position so score order alone would interleave them.
    type('time')
    await screen.findByText(/time\.example|example\.com/)
    const seen = kinds()
    expect(new Set(seen).size, `kind order was ${seen.join(',')}`).toBe(seen.filter((k, i) => i === 0 || k !== seen[i - 1]).length)
    expect(seen.length).toBeGreaterThan(2)
    expect(seen.every(Boolean), 'every row names its kind').toBe(true)
  })

  it('marks the matched part of the name with a <mark>', async () => {
    open()
    type('loot')
    await screen.findAllByRole('option')
    const option = document.querySelector('[data-command-id="nav:loot"]') as HTMLElement
    expect(option.querySelector('mark')?.textContent.toLowerCase()).toBe('loot')
  })

  it('shows actions and recent projects before pages on an empty query', async () => {
    bridge.project.list.mockResolvedValue([{ id: 'b', name: 'project-b', lastOpened: Date.now() }])
    open()
    await screen.findByText('project-b')
    const seen = kinds().filter((k, i, a) => i === 0 || k !== a[i - 1])
    expect(seen).toEqual(['action', 'project', 'nav', 'operator'])
  })

  it('dates a project last opened days ago, not by a clock time', async () => {
    bridge.project.list.mockResolvedValue([{ id: 'b', name: 'project-b', lastOpened: Date.now() - 3 * 86_400_000 }])
    open()
    const row = (await screen.findByText('project-b')).closest('[role="option"]') as HTMLElement
    expect(row.querySelector('.font-mono')?.textContent).toBe('3d ago')
  })

  it('draws a flat panel: no backdrop blur and no drop shadow', async () => {
    open()
    const panel = screen.getByRole('dialog')
    expect(panel.className).not.toMatch(/shadow/)
    expect(panel.parentElement?.className).not.toMatch(/backdrop-blur/)
  })
})

describe('settings in the palette', () => {
  const hit = searchSettings('proxy', t, 1)[0]

  it('finds a setting by its text and opens its page', async () => {
    expect(hit, 'fixture: some setting text contains "proxy"').toBeTruthy()
    const { onNavigate, onJump } = open()
    type('proxy')
    const rows = (await screen.findAllByRole('option')).filter((o) => o.getAttribute('data-kind') === 'setting')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows[0].querySelector('[data-testid="palette-where"]')?.textContent).toBe('Setting')
    fireEvent.click(rows[0])
    // A setting found by its text is a link into the page on screen: the way back is kept.
    expect(onJump).toHaveBeenCalledWith(expect.stringMatching(/^settings\/[A-Za-z]+/))
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('does not search settings for one character', async () => {
    open()
    type('p')
    await screen.findAllByRole('option')
    expect(kinds()).not.toContain('setting')
  })

  it('caps the settings rows and says when there are more', async () => {
    const q = ['capture', 'settings', 'proxy', 'event', 'the', 'port', 'ip', 'on'].find((w) => paletteSettingsHits(w, t, undefined, 8).hasMore)
    expect(q, 'fixture: a query with more than 8 setting matches').toBeTruthy()
    open()
    type(q!)
    expect(await screen.findByTestId('palette-settings-subset')).toBeTruthy()
    expect(kinds().filter((k) => k === 'setting')).toHaveLength(8)
  })
})

describe('settings rows are things to set', () => {
  it('lists the loot settings group, not its load-failure message or hint', async () => {
    open()
    type('loot')
    await screen.findAllByRole('option')
    const labels = screen.getAllByRole('option')
      .filter((o) => o.getAttribute('data-kind') === 'setting')
      .map((o) => o.querySelector('[title]')?.getAttribute('title'))
    expect(labels).toContain(t('settings.lootGroup'))
    expect(labels).not.toContain(t('settings.lootRulesFailed'))
    expect(labels).not.toContain(t('settings.lootHint'))
  })

  it('tells controls from messages by key', () => {
    for (const k of ['settings.lootRulesFailed', 'settings.lootHint', 'settings.lootRuleStopped', 'settings.lootBuiltin']) expect(isSettingControlKey(k), k).toBe(false)
    for (const k of ['settings.lootGroup', 'httpCapture.caReady']) expect(isSettingControlKey(k), k).toBe(true)
  })

  it('lists a label, not a sentence that happens to contain the word', () => {
    expect(looksLikeLabel('AI agent capture')).toBe(true)
    expect(looksLikeLabel('Only web-traffic capture needs this, and installing it needs a network connection. Without one, record commands now and install it later.')).toBe(false)
    expect(looksLikeLabel('截圖品質')).toBe(true)
    expect(looksLikeLabel('只有網路流量擷取需要這個。沒有它也能記錄指令。')).toBe(false)
    const { hits } = paletteSettingsHits('capture', t, undefined, 50)
    expect(hits.length).toBeGreaterThan(0)
    for (const h of hits) expect(looksLikeLabel(h.text), h.key).toBe(true)
  })

  it('renders every setting hit it counted, however late the word sits in the label', async () => {
    const q = ['capture', 'settings', 'proxy', 'event', 'port'].find((w) => paletteSettingsHits(w, t, undefined, 8).hits.length > 0)!
    const { hits } = paletteSettingsHits(q, t, undefined, 8)
    open()
    type(q)
    await screen.findAllByRole('option')
    expect(kinds().filter((k) => k === 'setting')).toHaveLength(hits.length)
  })
})

it('5: offers neither pause nor resume while the recording state is unknown', async () => {
  open({ recording: null })
  await screen.findAllByRole('option')
  expect(screen.queryByText(/pause recording|resume recording/i)).toBeNull()
})
