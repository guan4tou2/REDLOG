// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { CommandEndDetail } from '../src/renderer/src/components/TimelineEventDetails'

// Every reader shows a row marked `stdout_stderr: "merged"` as one terminal
// stream, and an unmarked row as before (#849).

const MERGED = 'Terminal output (stdout and stderr combined)'
const install = (rows: unknown[] = []): void => {
  window.localStorage.setItem('redlog-locale', 'en')
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: { commandOutput: vi.fn(async () => ({ items: rows, hasMore: false })), onNewBatch: vi.fn(() => () => {}) }
  }
}
afterEach(() => { cleanup(); window.localStorage.clear() })
const detail = (data: Record<string, unknown>) =>
  render(<I18nProvider><CommandEndDetail projectId="project" eventId="command" data={data} /></I18nProvider>)

describe('CommandEndDetail', () => {
  it('a marked row is one terminal output with no stdout or stderr label', () => {
    install()
    detail({ stdout: 'a\nc\nb\n', stdout_stderr: 'merged' })
    expect(screen.getByText(MERGED)).toBeTruthy()
    expect(screen.queryByText('stdout')).toBeNull()
    expect(screen.queryByText('stderr')).toBeNull()
  })
  it('an unmarked row with both streams keeps both labels', () => {
    install()
    detail({ stdout: 'a\n', stderr: 'b\n' })
    expect(screen.getByText('stdout')).toBeTruthy()
    expect(screen.getByText('stderr')).toBeTruthy()
    expect(screen.queryByText(MERGED)).toBeNull()
  })
  it('an unmarked row with a stdout only keeps the stdout label', () => {
    install()
    detail({ stdout: 'a\n' })
    expect(screen.getByText('stdout')).toBeTruthy()
    expect(screen.queryByText(MERGED)).toBeNull()
  })
})

describe('late output of a command', () => {
  const data = { command: 'sleep 1; echo hi &', command_id: 'c1', late_output: true, exit_code: 0 }
  it('merged chunks show one terminal output', async () => {
    install([{ id: 'a', data: { seq: 1, late: true, stream: 'merged', stdout_stderr: 'merged', stdout: 'hi\n' } }])
    detail(data)
    await waitFor(() => expect(screen.getByTestId('late-output').textContent).toContain('hi'))
    expect(screen.getByText(MERGED)).toBeTruthy()
    expect(screen.queryByText('stdout')).toBeNull()
    expect(screen.queryByText('stderr')).toBeNull()
  })
  it('unmarked chunks keep stdout and stderr', async () => {
    install([{ id: 'a', data: { seq: 1, late: true, stdout: 'hi\n' } }, { id: 'b', data: { seq: 2, late: true, stderr: 'oops\n' } }])
    detail(data)
    await waitFor(() => expect(screen.getByTestId('late-output').textContent).toContain('oops'))
    expect(screen.getByText('stdout')).toBeTruthy()
    expect(screen.getByText('stderr')).toBeTruthy()
    expect(screen.queryByText(MERGED)).toBeNull()
  })
})
