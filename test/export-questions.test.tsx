// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { ExportMenu } from '../src/renderer/src/components/ExportMenu'

// Spec 077 T032 (FR-026, FR-035): the 待確認 row of the inclusion section opens
// into one line per question group. An answer calls `delivery.answer` and the
// dialog resolves a new plan at once; splitting a group by terminal resolves
// again with the key in the split option (not in the request). The list stays open across re-resolves.

type Question = { key: string; count: number; sessions: number; hint: string | null; rulePattern?: string }
type Request = Record<string, unknown>
type Options = { splitGroups?: string[] }

const CD: Question = { key: 'cmd:cd', count: 10, sessions: 2, hint: null, rulePattern: 'cd *' }
const LS: Question = { key: 'cmd:ls', count: 4, sessions: 1, hint: '10.0.0.5' }

let requests: Request[] = []
let options: Options[] = []
let answered = false
let nothingAsked = false
let answers: Array<{ planId: string; key: string; decision: string }> = []
let answerResult: Promise<{ ok: true; marks: number } | { ok: false; error: string }> | null = null

function questionsFor(split: Options): Question[] {
  if (nothingAsked) return []
  const rest = answered ? [LS] : [CD, LS]
  if (!split.splitGroups?.includes('cmd:cd') || answered) return rest
  return [{ key: 'cmd:cd@t1', count: 6, sessions: 1, hint: null }, { key: 'cmd:cd@t2', count: 4, sessions: 1, hint: null }, LS]
}

function installBridge(): void {
  requests = []
  options = []
  answers = []
  answered = false
  nothingAsked = false
  answerResult = null
  ;(window as unknown as { redlog: unknown }).redlog = {
    data: {
      recentExport: vi.fn(async () => ({ ok: true, delivery: null })),
      resolveExportPlan: async (request: Request, split: Options = {}) => {
        requests.push(request)
        options.push(split)
        const questions = questionsFor(split)
        const unanswered = questions.reduce((sum, q) => sum + q.count, 0)
        return {
          ok: true,
          plan: {
            id: 'plan-1', fingerprint: 'abc', expiresAt: Date.now() + 1000,
            snapshot: { chainedMaxRowId: 1, loggedMaxRowId: 1, takenAt: 1_700_000_000_000 },
            scopeFile: null, scopeFileState: 'none',
            scopeSnapshot: { targets: ['10.0.0.0/24'], excludeTargets: [], personalDomains: [] },
            capabilities: { snapshot: true, boundedSubset: false, scopeMasking: 'optional', piiScrubbing: false, attachments: true },
            request: { ...request, format: 'bundle', subset: { kind: 'all' }, scopeOnly: false, scrubPii: false, includeOutOfScope: false },
            counts: {
              examined: 6 + unanswered, included: 6, inScope: 6, outOfScope: 0, includedOutOfScope: 0, deliveredByDecision: 0,
              unanswered, operatorExcluded: 0, cleared: 0, reclassified: 0, redacted: 0,
              attachmentsIncluded: 0, attachmentsMissing: 0, attachmentsUnattributed: 0, unsupported: 0
            },
            questions
          }
        }
      },
      executeExportPlan: async () => ({ ok: false, error: 'not-used' })
    },
    delivery: {
      answer: async (input: { planId: string; key: string; decision: string }) => {
        answers.push(input)
        if (answerResult) return answerResult
        answered = true
        return { ok: true as const, marks: 1 }
      }
    }
  }
}

const open = (): void => { fireEvent.click(screen.getByLabelText('Export')) }
const unansweredRow = async (): Promise<HTMLElement> => {
  const inclusion = await screen.findByTestId('export-inclusion')
  return within(inclusion).getByRole('button', { name: /Unanswered/ })
}
const lines = (): HTMLElement[] => screen.queryAllByTestId('export-question')

describe('ExportMenu: the unanswered row opens into question groups', () => {
  beforeEach(() => { installBridge() })
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it('is collapsed by default, and opening it names each group with its count', async () => {
    render(<I18nProvider><ExportMenu /></I18nProvider>)
    open()
    const row = await unansweredRow()
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(row.textContent).toMatch(/Unanswered\s*14/)
    expect(lines()).toHaveLength(0)

    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(lines()).toHaveLength(2)
    const [cd, ls] = lines()
    expect(within(cd).getByText('cd')).toBeTruthy()
    expect(within(cd).getByText('10')).toBeTruthy()
    expect(within(cd).getByText('2 terminals')).toBeTruthy()
    expect(within(ls).getByText('ls')).toBeTruthy()
    expect(within(ls).getByText('4')).toBeTruthy()
    expect(within(ls).getByText('10.0.0.5')).toBeTruthy()
    // Split is offered for a group that spans terminals, and only for that one.
    expect(screen.getAllByRole('button', { name: 'Split by terminal' })).toHaveLength(1)
    expect(within(ls).queryByText(/terminals/)).toBeNull()
  })

  it('delivering a group answers it, resolves a new plan, and keeps the list open', async () => {
    render(<I18nProvider><ExportMenu /></I18nProvider>)
    open()
    fireEvent.click(await unansweredRow())
    const before = requests.length
    fireEvent.click(within(lines()[0]).getByRole('button', { name: 'Deliver' }))
    await waitFor(() => expect(answers).toEqual([{ planId: 'plan-1', key: 'cmd:cd', decision: 'deliver' }]))
    await waitFor(() => expect(requests.length).toBe(before + 1))
    await waitFor(() => expect(lines()).toHaveLength(1))
    expect(lines()[0].textContent).toContain('ls')
    expect((await unansweredRow()).getAttribute('aria-expanded')).toBe('true')
  })

  it('not delivering a group answers with withhold', async () => {
    render(<I18nProvider><ExportMenu /></I18nProvider>)
    open()
    fireEvent.click(await unansweredRow())
    fireEvent.click(within(lines()[1]).getByRole('button', { name: "Don't deliver" }))
    await waitFor(() => expect(answers).toEqual([{ planId: 'plan-1', key: 'cmd:ls', decision: 'withhold' }]))
  })

  it.each([
    ["Don't deliver", 'project', 'withhold', 'project'],
    ["Don't deliver", 'machine', 'withhold', 'machine'],
    ['Deliver', 'machine', 'deliver', 'project']
  ])('answers %s with the applicable rule scope after selecting %s', async (button, selected, decision, always) => {
    render(<I18nProvider><ExportMenu /></I18nProvider>)
    open()
    fireEvent.click(await unansweredRow())
    const [cd, ls] = lines().map(line => within(line))
    expect(ls.queryByRole('checkbox', { name: 'Always' })).toBeNull()
    expect(cd.queryByRole('combobox', { name: 'Rule scope' })).toBeNull()
    fireEvent.click(cd.getByRole('checkbox', { name: 'Always' }))
    const scope = cd.getByRole<HTMLSelectElement>('combobox', { name: 'Rule scope' })
    expect(scope.value).toBe('project')
    if (selected !== 'project') fireEvent.change(scope, { target: { value: selected } })
    fireEvent.click(cd.getByRole('button', { name: button }))
    await waitFor(() => expect(answers).toEqual([{ planId: 'plan-1', key: 'cmd:cd', decision, always }]))
  })

  it('splitting by terminal resolves again with the key in splitGroups', async () => {
    render(<I18nProvider><ExportMenu /></I18nProvider>)
    open()
    fireEvent.click(await unansweredRow())
    fireEvent.click(screen.getByRole('button', { name: 'Split by terminal' }))
    await waitFor(() => expect(options.at(-1)?.splitGroups).toEqual(['cmd:cd']))
    await waitFor(() => expect(lines()).toHaveLength(3))
    expect(lines()[0].textContent).toMatch(/^cdt16/)
    expect(lines()[1].textContent).toMatch(/^cdt24/)
    expect(screen.queryByRole('button', { name: 'Split by terminal' })).toBeNull()
    expect(answers).toEqual([])
  })

  it('disables every control while an answer is in flight', async () => {
    let release: (v: { ok: true; marks: number }) => void = () => {}
    answerResult = new Promise((resolve) => { release = resolve })
    render(<I18nProvider><ExportMenu /></I18nProvider>)
    open()
    fireEvent.click(await unansweredRow())
    fireEvent.click(within(lines()[0]).getByRole('button', { name: 'Deliver' }))
    await waitFor(() => expect(answers).toHaveLength(1))
    for (const b of screen.getAllByRole('button', { name: /^(Deliver|Don't deliver|Split by terminal)$/ })) {
      expect((b as HTMLButtonElement).disabled).toBe(true)
    }
    answered = true
    release({ ok: true, marks: 1 })
    await waitFor(() => expect(lines()).toHaveLength(1))
  })

  it('says a refused answer was not recorded under the list, and resolves again', async () => {
    answerResult = Promise.resolve({ ok: false, error: 'unknown-group' })
    render(<I18nProvider><ExportMenu /></I18nProvider>)
    open()
    fireEvent.click(await unansweredRow())
    const before = requests.length
    fireEvent.click(within(lines()[0]).getByRole('button', { name: 'Deliver' }))
    const line = await screen.findByTestId('export-answer-error')
    expect(line.getAttribute('role')).toBe('alert')
    expect(line.textContent).toContain('The answer was not recorded.')
    expect(line.textContent).toContain('unknown-group')
    expect(requests.length).toBe(before + 1)
    expect(screen.queryByTestId('export-run-error')).toBeNull()
    expect((screen.getByTestId('export-confirm') as HTMLButtonElement).disabled).toBe(false)
    // The next answer clears it.
    answerResult = null
    fireEvent.click(within(lines()[0]).getByRole('button', { name: "Don't deliver" }))
    await waitFor(() => expect(screen.queryByTestId('export-answer-error')).toBeNull())
  })

  it('keeps the split out of the request', async () => {
    render(<I18nProvider><ExportMenu /></I18nProvider>)
    open()
    fireEvent.click(await unansweredRow())
    fireEvent.click(screen.getByRole('button', { name: 'Split by terminal' }))
    await waitFor(() => expect(options.at(-1)?.splitGroups).toEqual(['cmd:cd']))
    expect(JSON.stringify(requests.at(-1))).not.toContain('cmd:cd')
  })

  it('has no disclosure when nothing is unanswered', async () => {
    nothingAsked = true
    render(<I18nProvider><ExportMenu /></I18nProvider>)
    open()
    const inclusion = await screen.findByTestId('export-inclusion')
    expect(inclusion.textContent).toMatch(/In scope/)
    expect(inclusion.textContent).not.toMatch(/Unanswered/)
    expect(within(inclusion).queryByRole('button')).toBeNull()
  })
})
