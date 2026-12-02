// @vitest-environment jsdom
//
// The Windows install smoke failed three times on a built-in terminal whose
// shell had printed its prompt and whose page showed none of it (2026-11-15
// twice, 2026-11-30): a pid, a recording with ~1,400 bytes in it, and a
// `.xterm` whose text was 33 spaces.
//
// The page was the first-run screen in the runner's 1024x720 window, where the
// terminal opens under both setup steps and below the fold. xterm draws no row
// while its screen is outside the viewport: RenderService pauses on its own
// IntersectionObserver and repaints when the screen comes back. So the prompt
// was in xterm's buffer and in the recording, and not in the DOM the smoke
// reads. Nothing was lost; nothing was drawn.
//
// This runs the real xterm. The viewport is the one thing stood in for: an
// element is in view once something has scrolled to it or to an ancestor, and
// an observer hears about it on the next frame, as in a browser.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Terminal } from '@xterm/xterm'
import { I18nProvider } from '../src/renderer/src/i18n'
import { FirstRunView } from '../src/renderer/src/components/FirstRunView'

vi.mock('@xterm/xterm/css/xterm.css', () => ({}))

const PROMPT = 'PS C:\\Users\\op> '

type Entry = { isIntersecting: boolean; intersectionRatio: number }
const scrolledTo = new Set<Element>()
const observers = new Set<ViewportObserver>()
const inView = (el: Element): boolean => [...scrolledTo].some((s) => s.contains(el))
const nextFrame = (fn: () => void): void => { requestAnimationFrame(() => fn()) }

class ViewportObserver {
  private seen = new Map<Element, boolean | null>()
  constructor(private readonly cb: (entries: Entry[]) => void) { observers.add(this) }
  // A new target is always reported once, in view or not.
  observe(el: Element): void { this.seen.set(el, null); nextFrame(() => this.check()) }
  unobserve(el: Element): void { this.seen.delete(el) }
  disconnect(): void { this.seen.clear() }
  check(): void {
    for (const [el, was] of this.seen) {
      const now = inView(el)
      if (now === was) continue
      this.seen.set(el, now)
      this.cb([{ isIntersecting: now, intersectionRatio: now ? 1 : 0 }])
    }
  }
}

const frames = async (n = 3): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => nextFrame(r))
}
const drawn = (): string => document.querySelector('.xterm-rows')?.textContent ?? ''

let ptyData: ((data: string) => void) | null = null
const never = (): (() => void) => () => {}

function installBridge(): void {
  ;(window as unknown as { redlog: unknown }).redlog = {
    platform: 'darwin',
    events: { query: async () => [], commandEvidence: async () => ({ builtin: false, external: false }), onNewBatch: never },
    runtime: {
      preflight: async () => ({
        platform: 'darwin', shell: { name: 'zsh', hookId: 'shell-zsh' },
        checks: ['python3', 'curl', 'zsh', 'bash', 'mitmdump'].map((id) => ({ id, found: true, neededFor: [] }))
      })
    },
    hooks: { detect: async () => [] },
    httpCapture: { status: async () => ({ state: 'stopped', url: null }), onVerify: never },
    config: { get: async () => ({}) },
    wsl: { listDistros: async () => [] },
    terminal: {
      list: async () => [], shells: async () => [],
      spawn: async () => ({ pid: 8368, shell: 'powershell.exe', shellLabel: 'powershell.exe', hookSourced: true, recording: true, castTruncated: false, paused: false }),
      onData: (_id: string, cb: (data: string) => void) => { ptyData = cb; return () => { ptyData = null } },
      onExit: never, onCastState: never,
      write() {}, resize() {}, ack() {}, kill() {}
    }
  }
}

// jsdom's own window is what xterm reads (`ownerDocument.defaultView`); the
// test's globals are what the app's components read.
const realms = (): Array<Record<string, unknown>> =>
  [globalThis as unknown as Record<string, unknown>, document.defaultView as unknown as Record<string, unknown>]

beforeEach(() => {
  localStorage.setItem('redlog-locale', 'en')
  scrolledTo.clear(); observers.clear(); ptyData = null
  for (const realm of realms()) {
    realm.IntersectionObserver = ViewportObserver
    realm.ResizeObserver = class { observe(): void {} unobserve(): void {} disconnect(): void {} }
    realm.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
  }
  Element.prototype.scrollIntoView = function (this: Element): void {
    scrolledTo.add(this)
    nextFrame(() => { for (const o of observers) o.check() })
  }
})

afterEach(() => {
  cleanup()
  for (const realm of realms()) { delete realm.IntersectionObserver; delete realm.ResizeObserver; delete realm.matchMedia }
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
  localStorage.clear()
})

it('a terminal outside the viewport keeps its output and draws none of it until it is in view', async () => {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const term = new Terminal({ cols: 80, rows: 24 })
  try {
    term.open(host)
    await frames()
    await new Promise<void>((done) => term.write(PROMPT, done))
    await frames()

    expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe(PROMPT)
    // One cell: the cursor of the empty screen xterm drew when it opened.
    expect(drawn()).toBe(' ')
    // What the smoke received as the terminal's text, to the character: that
    // cell and the 32 spaces xterm measured it with.
    expect(drawn() + host.querySelector('.xterm-width-cache-measure-container')?.textContent).toBe(' '.repeat(33))

    host.scrollIntoView()
    await frames()
    expect(drawn()).toContain(PROMPT.trimEnd())
  } finally {
    term.dispose()
    host.remove()
  }
})

it('opening the built-in terminal on the first-run page brings it into view, so its prompt is drawn', async () => {
  installBridge()
  render(<I18nProvider><FirstRunView onNavigate={() => {}} renderCaptureCard={() => <div />} /></I18nProvider>)

  fireEvent.click(await screen.findByTestId('first-run-builtin-toggle'))
  await waitFor(() => expect(document.querySelector('.xterm-rows')).not.toBeNull())
  await waitFor(() => expect(ptyData).not.toBeNull())
  // The viewport has answered long before a shell prints anything.
  await act(async () => { await frames() })

  // A hooked pane's first output ends RedLog's setup line with a clear, and a
  // fresh pane draws from that clear on (lib/terminalSetupHold.ts). The prompt
  // comes after it, as it does from a real shell.
  await act(async () => { ptyData!('\x1b[H\x1b[2J' + PROMPT) })
  await waitFor(() => expect(drawn()).toContain(PROMPT.trimEnd()))
})
