// #222: the export preview lists each file the bundle would carry, with the
// targets it is tied to, and the operator can leave any of them out.
//
// A terminal recording spans every command typed in it. RedLog does not trim
// it, so a cast whose commands touched targets A and B is labelled as
// spanning both — never as scope-clean because the event filter was.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { isAttachmentId, withheldAttachments, withheldCastCount, type DeliveryVerdict } from '../src/core/export-attachments'
import { listExportAttachments } from './helpers/export-attachment-folds'
import { normalizeExportRequest } from '../src/core/export-plan'

const base = { timestamp: 1, engagementId: 'e', sessionId: 's', operatorId: 'o', hostname: '', sourceIP: null, hash: null, prevHash: null, signature: null, createdAt: 1 }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ev = (id: string, agentType: string, targetId: string | null, data: Record<string, unknown>): any => ({ ...base, id, agentType, targetId, data })

describe('listExportAttachments', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-attach-'))
    for (const d of ['screenshots', 'casts', 'http-bodies']) fs.mkdirSync(path.join(dir, d))
    fs.writeFileSync(path.join(dir, 'casts', 'term-1.cast'), 'x'.repeat(10))
    fs.writeFileSync(path.join(dir, 'casts', 'term-2.cast'), 'y')
    fs.writeFileSync(path.join(dir, 'casts', 'orphan.cast'), 'z')
    fs.writeFileSync(path.join(dir, 'screenshots', 'a.jpg'), 'img')
    fs.writeFileSync(path.join(dir, 'screenshots', 'b.jpg'), 'img')
    fs.writeFileSync(path.join(dir, 'http-bodies', 'h1.body'), 'body')
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  const events = (): unknown[] => [
    // One terminal session moved between two targets.
    ev('c1', 'shell', '10.0.0.1', { subtype: 'command_end', terminalId: 't1', io: { stream: 'cast', ref: '/p/casts/term-1.cast', off: 0, len: 5 } }),
    ev('c2', 'shell', '10.0.0.2', { subtype: 'command_end', terminalId: 't1', io: { stream: 'cast', ref: '/p/casts/term-1.cast', off: 5, len: 5 } }),
    // Another session stayed on one.
    ev('c3', 'shell', '10.0.0.1', { subtype: 'command_end', terminalId: 't2', io: { stream: 'cast', ref: '/p/casts/term-2.cast', off: 0, len: 1 } }),
    ev('s1', 'screenshot', '10.0.0.1', { filename: 'a.jpg' }),
    ev('s2', 'screenshot', '203.0.113.9', { filename: 'b.jpg' }),
    ev('h', 'scanner', '10.0.0.1', { request_body_ref: { sha256: 'h1' }, response_body_ref: { sha256: 'gone' } })
  ]

  it('says which targets each cast spans, and never scope-drops a cast', () => {
    const rows = listExportAttachments(dir, events() as never)
    const byId = new Map(rows.map((r) => [r.id, r]))
    expect(byId.get('casts/term-1.cast')).toMatchObject({ kind: 'cast', targets: ['10.0.0.1', '10.0.0.2'], attribution: 'cross-target', status: 'included', source: 't1', bytes: 10 })
    expect(byId.get('casts/term-2.cast')).toMatchObject({ targets: ['10.0.0.1'], attribution: 'target' })
    expect(byId.get('casts/orphan.cast')).toMatchObject({ attribution: 'unattributed', status: 'included' })
  })

  it('marks present files that cannot be masked without classifying a missing file', () => {
    fs.writeFileSync(path.join(dir, 'http-bodies', 'h2.body'), 'text')
    const rows = listExportAttachments(dir, [
      ...events(),
      ev('aliases', 'scanner', '10.0.0.1', {
        request_body_ref: { sha256: 'h1', encoding: 'base64' },
        response_body_ref: { sha256: 'h2', encoding: 'text' }
      })
    ] as never)
    const byId = new Map(rows.map(row => [row.id, row]))
    expect(byId.get('screenshots/a.jpg')?.unredactable).toBe(true)
    expect(byId.get('casts/term-1.cast')?.unredactable).toBe(true)
    expect(byId.get('http-bodies/h1.body')?.unredactable).toBe(true)
    expect(byId.get('http-bodies/h2.body')?.unredactable).toBeUndefined()
    expect(byId.get('http-bodies/gone.body')).toMatchObject({ status: 'missing' })
    expect(byId.get('http-bodies/gone.body')?.unredactable).toBeUndefined()
  })

  it('keeps segmented casts tied to the same terminal and targets', () => {
    fs.writeFileSync(path.join(dir, 'casts', 'term-1.part000002.cast'), '{}\n')
    const rows = listExportAttachments(dir, events() as never)
    expect(rows.find(r => r.id === 'casts/term-1.part000002.cast')).toMatchObject({
      source: 't1', targets: ['10.0.0.1', '10.0.0.2'], attribution: 'cross-target', status: 'included'
    })
  })

  it('reports a missing closed recording part instead of silently shrinking the bundle', () => {
    const rows = listExportAttachments(dir, [ev('end', 'shell', '10.0.0.1', {
      subtype: 'session_end', terminalId: 't1', castPath: '/p/casts/term-1.cast',
      castSegments: [{ path: '/p/casts/term-1.cast' }, { path: '/p/casts/term-1.part000002.cast' }]
    })])
    expect(rows.find(r => r.id === 'casts/term-1.part000002.cast')).toMatchObject({ status: 'missing', bytes: null, source: 't1' })
  })

  it('exports original stream bytes through the shared body reference registry', () => {
    fs.writeFileSync(path.join(dir, 'http-bodies', 'raw-stream.body'), Buffer.from([255, 0, 27, 65]))
    const rows = listExportAttachments(dir, [ev('chunk', 'shell', '10.0.0.1', {
      subtype: 'command_output', command_id: 'c1', streamed: true, seq: 1,
      output_body_ref: { sha256: 'raw-stream', size: 4, file: 'raw-stream.body', encoding: 'base64' }
    })])
    expect(rows.find(r => r.id === 'http-bodies/raw-stream.body')).toMatchObject({ status: 'included', bytes: 4, targets: ['10.0.0.1'] })
  })

  // The listing judges no scope: a screenshot whose row `deliver` withholds is in
  // `withheld.screenshots` and is not listed.
  it('does not list a screenshot whose row is withheld, and reports a missing body as missing', () => {
    const withheld = withheldAttachments(() => events() as never, {
      verdict: (row) => (row.targetId === '203.0.113.9' ? 'out-of-scope' : null), anyDoNotExport: false
    })
    const rows = listExportAttachments(dir, events() as never, { withheld })
    const byId = new Map(rows.map((r) => [r.id, r]))
    expect(byId.get('screenshots/a.jpg')?.status).toBe('included')
    expect(byId.has('screenshots/b.jpg')).toBe(false)
    expect(byId.get('http-bodies/h1.body')?.status).toBe('included')
    expect(byId.get('http-bodies/gone.body')).toMatchObject({ status: 'missing', bytes: null })
  })

  // Spec 052 T021. A command's output over the inline threshold is kept whole
  // in the body store and referenced from the event, the way an HTTP body
  // already is (research.md T006). A ref the export does not know about is a
  // body that exists on the operator's disk and not in the bundle the client
  // reads — the quietest kind of evidence loss there is, because every count
  // still adds up.
  it('carries a command body the same way it carries an HTTP one', () => {
    fs.writeFileSync(path.join(dir, 'http-bodies', 'scan.body'), 'x'.repeat(60_000))
    const withScan = [
      ...events(),
      ev('big', 'shell', '10.0.0.1', {
        subtype: 'command_end', command: 'nmap -A 10.0.0.1',
        stdout_ref: { sha256: 'scan', size: 60_000, file: 'scan.body', encoding: 'text' }
      })
    ]
    const rows = listExportAttachments(dir, withScan as never)
    const row = rows.find((r) => r.id === 'http-bodies/scan.body')
    expect(row, 'the command body is not in the bundle').toBeTruthy()
    expect(row).toMatchObject({ status: 'included', bytes: 60_000, targets: ['10.0.0.1'] })
  })

  it('marks what the operator left out, without touching the file', () => {
    const rows = listExportAttachments(dir, events() as never, { exclude: new Set(['casts/term-1.cast']) })
    expect(rows.find((r) => r.id === 'casts/term-1.cast')?.status).toBe('excluded-by-operator')
    expect(fs.existsSync(path.join(dir, 'casts', 'term-1.cast'))).toBe(true)
  })
})

// Spec 077 FR-046: an attachment follows the rows an export leaves out. A
// recording is never trimmed, so one that holds a withheld row does not travel
// at all; a screenshot a withheld row names is not listed.
describe('attachments follow the rows an export leaves out (FR-046)', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-withheld-'))
    for (const d of ['screenshots', 'casts']) fs.mkdirSync(path.join(dir, d))
    fs.writeFileSync(path.join(dir, 'casts', 'term-1.cast'), 'x'.repeat(10))
    fs.writeFileSync(path.join(dir, 'casts', 'term-1.part000002.cast'), 'z'.repeat(10))
    fs.writeFileSync(path.join(dir, 'casts', 'term-2.cast'), 'y'.repeat(10))
    fs.writeFileSync(path.join(dir, 'screenshots', 'a.jpg'), 'img')
    fs.writeFileSync(path.join(dir, 'screenshots', 'b.jpg'), 'img')
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  const session = (id: string, terminalId: string, castPath: string): unknown =>
    ev(id, 'shell', '10.0.0.1', { subtype: 'session_end', terminalId, castPath })
  const command = (id: string, terminalId: string, extra: Record<string, unknown> = {}): unknown =>
    ev(id, 'shell', '10.0.0.1', { subtype: 'command_end', terminalId, command_id: `cmd-${id}`, ...extra })
  const castRef = (name: string): Record<string, unknown> => ({ io: { stream: 'cast', ref: `/p/casts/${name}`, off: 0, len: 5 } })
  /** The rows an export leaves out, by the two tests the plan applies. The
   *  function decides how much of the snapshot to read, so the reader here
   *  records what it was asked for. */
  const markedVerdict = (marked: string[]): DeliveryVerdict => (row) => (marked.includes(row.id) ? 'do-not-export' : null)
  const held = (rows: unknown[], marked: string[] = [], scope?: Record<string, unknown>): ReturnType<typeof withheldAttachments> =>
    withheldAttachments(() => rows as never, { verdict: markedVerdict(marked), anyDoNotExport: marked.length > 0, scope: scope as never })

  // A pane outlives a project switch, so it can hold two recordings under one
  // `terminalId` (test/terminal-session-rotation.test.ts). A marked row that
  // names the recording it was typed into belongs to that one, not to whichever
  // session row was read last.
  const twoRecordings = (): unknown[] => [
    ev('s1', 'shell', '10.0.0.1', { subtype: 'session_end', source: 'builtin-terminal', terminalId: 't1', recordingId: 'rec-1', castPath: '/p/casts/a.cast' }),
    ev('s2', 'shell', '10.0.0.1', { subtype: 'session_end', source: 'builtin-terminal', terminalId: 't1', recordingId: 'rec-2', castPath: '/p/casts/b.cast' })
  ]
  const markedStart = (extra: Record<string, unknown> = {}): unknown =>
    ev('w1', 'shell', '10.0.0.1', { subtype: 'command_start', terminalId: 't1', command_id: 'c1', ...extra })

  it('attributes a marked command to the recording it was typed into, not the pane\'s last one', () => {
    const rows = [...twoRecordings(), markedStart({ recordingId: 'rec-1' })]
    expect([...held(rows, ['w1']).casts.entries()]).toEqual([['a.cast', 1]])
  })

  it('holds every recording of a pane back for a marked row that cannot name its own', () => {
    const rows = [...twoRecordings(), markedStart()]
    expect([...held(rows, ['w1']).casts.entries()].sort()).toEqual([['a.cast', 1], ['b.cast', 1]])
  })

  it('falls back to the pane when the marked row names a recording no session row does', () => {
    const rows = [...twoRecordings(), markedStart({ recordingId: 'rec-gone' })]
    expect([...held(rows, ['w1']).casts.entries()].sort()).toEqual([['a.cast', 1], ['b.cast', 1]])
  })

  // #328 follow-up. Only RedLog's own terminal code writes a session row in
  // process; the pane's shell hook writes through the API or the spool, and so
  // can anything that holds the project token. A row from there that pairs a
  // recording id with another cast must not take the recording's cast away
  // from a marked row that names only the recording.
  const inProcess = { _ingest: { door: 'in-process', producer: 'in-process', auth: 'in-process' } }
  const viaApi = { _ingest: { door: 'legacy-api', producer: 'legacy', auth: 'bearer' } }
  const viaSpool = { _ingest: { door: 'legacy-handoff', producer: 'legacy-handoff', auth: 'none' } }
  const realStart = (): unknown => ev('s1', 'shell', '10.0.0.1',
    { subtype: 'session_start', source: 'builtin-terminal', terminalId: 't1', recordingId: 'rec-1', castPath: '/p/casts/term-1.cast', ...inProcess })

  it('names a recording\'s cast from an in-process session row only, not a forged row read after it', () => {
    for (const stamp of [viaApi, viaSpool]) {
      for (const forged of [
        ev('f1', 'shell', '10.0.0.1', { subtype: 'session_end', source: 'builtin-terminal', terminalId: 't9', recordingId: 'rec-1', castPath: '/p/casts/decoy.cast', ...stamp }),
        ev('f1', 'shell', '10.0.0.1', { subtype: 'command_end', recordingId: 'rec-1', castPath: 'decoy.cast', ...stamp })
      ]) {
        const rows = [realStart(), forged, ev('w1', 'shell', '10.0.0.1', { subtype: 'command_end', terminalId: 't9', command_id: 'c1', recordingId: 'rec-1', ...stamp })]
        const casts = held(rows, ['w1']).casts
        expect(casts.get('term-1.cast')).toBe(1)
        expect(casts.has('decoy.cast')).toBe(false)
      }
    }
  })

  // The recording is still running: its session_start is the only session row,
  // and the marked command has not ended, so it carries no io.ref.
  it('holds a running recording back for a marked command that has not ended, whatever is forged after it', () => {
    const rows = [realStart(),
      ev('w1', 'shell', '10.0.0.1', { subtype: 'command_start', source: 'builtin-terminal', terminalId: 't9', command_id: 'c1', recordingId: 'rec-1', ...viaApi }),
      ev('f1', 'shell', '10.0.0.1', { recordingId: 'rec-1', castPath: 'decoy.cast', ...viaApi })]
    expect([...held(rows, ['w1']).casts.entries()]).toEqual([['term-1.cast', 1]])
  })

  it('holds every cast in-process session rows name for one recording when they disagree', () => {
    const rows = [realStart(),
      ev('s2', 'shell', '10.0.0.1', { subtype: 'session_end', source: 'builtin-terminal', terminalId: 't1', recordingId: 'rec-1', castPath: '/p/casts/term-2.cast', ...inProcess }),
      markedStart({ recordingId: 'rec-1', terminalId: 't9' })]
    expect([...held(rows, ['w1']).casts.entries()].sort()).toEqual([['term-1.cast', 1], ['term-2.cast', 1]])
  })

  // A session row written before the stamp existed (a pre-restart import) has
  // no `_ingest`, and may not say `source`. It still names its recording's
  // cast, so a withheld row that names only the recording keeps its hold.
  it('counts an unstamped session row toward the recording, whatever its source', () => {
    const rows = [ev('s1', 'shell', '10.0.0.1', { subtype: 'session_end', recordingId: 'rec-1', castPath: '/p/casts/term-1.cast' }),
      ev('w1', 'shell', '10.0.0.1', { subtype: 'command_end', command_id: 'c1', recordingId: 'rec-1' })]
    expect([...held(rows, ['w1']).casts.entries()]).toEqual([['term-1.cast', 1]])
  })

  it('falls back to the pane when only a forged row names the recording', () => {
    const rows = [session('s1', 't1', '/p/casts/term-1.cast'),
      ev('f1', 'shell', '10.0.0.1', { subtype: 'session_start', source: 'builtin-terminal', terminalId: 't9', recordingId: 'rec-1', castPath: '/p/casts/decoy.cast', ...viaApi }),
      markedStart({ recordingId: 'rec-1' })]
    expect(held(rows, ['w1']).casts.get('term-1.cast')).toBe(1)
  })

  it('lets an io.ref outrank the recording id on the same marked row', () => {
    const rows = [...twoRecordings(), markedStart({ recordingId: 'rec-1', ...castRef('b.cast') })]
    expect([...held(rows, ['w1']).casts.entries()]).toEqual([['b.cast', 1]])
  })

  it('finds a recording by io.ref, and one only by terminalId', () => {
    const rows = [session('s1', 't1', '/p/casts/term-1.cast'), session('s2', 't2', '/p/casts/term-2.cast'),
      command('w1', 't1', castRef('term-1.cast')), command('w2', 't2')]
    expect([...held(rows, ['w1', 'w2']).casts.entries()].sort()).toEqual([['term-1.cast', 1], ['term-2.cast', 1]])
  })

  it('resolves a terminal from a session row that is itself withheld', () => {
    // The only row naming the cast is one of the withheld rows.
    const rows = [session('s1', 't1', '/p/casts/term-1.cast'), command('w1', 't1')]
    expect(held(rows, ['s1', 'w1']).casts.get('term-1.cast')).toBe(2)
  })

  it('counts a command once however many of its rows were withheld', () => {
    const rows = [
      session('s1', 't1', '/p/casts/term-1.cast'),
      command('w1', 't1', { ...castRef('term-1.cast'), command_id: 'c1' }),
      // A marked command's background output rows are withheld with it.
      ev('w1-out', 'shell', '10.0.0.1', { subtype: 'command_output', terminalId: 't1', command_id: 'c1', late: true }),
      command('w2', 't1', { ...castRef('term-1.cast'), command_id: 'c2' })
    ]
    expect(held(rows, ['w1', 'w1-out', 'w2']).casts.get('term-1.cast')).toBe(2)
  })

  it('counts a row with no command_id as itself', () => {
    const rows = [session('s1', 't1', '/p/casts/term-1.cast'),
      ev('w1', 'shell', '10.0.0.1', { subtype: 'command_end', terminalId: 't1' }),
      ev('w2', 'shell', '10.0.0.1', { subtype: 'command_end', terminalId: 't1' })]
    expect(held(rows, ['w1', 'w2']).casts.get('term-1.cast')).toBe(2)
  })

  // Only a mark holds a recording back. A command on a personal domain is left
  // out as a row, and the recording it was typed into still travels — the
  // default personal-domain list is loopback, so the other rule would cost
  // every default project its recordings.
  it('does not hold a recording back for a command on a personal domain', () => {
    const rows = [session('s1', 't1', '/p/casts/term-1.cast'), command('w1', 't1')]
    const scope = { targets: ['10.0.0.1'], excludeTargets: [], personalDomains: ['personal.test'] }
    const personal = [rows[0], { ...(rows[1] as object), targetId: 'personal.test' }]
    expect(held(personal, [], scope).casts.size).toBe(0)
    // And a mark elsewhere does not turn the personal-domain command into one.
    const elsewhere = [...personal, command('w2', 't9')]
    expect(held(elsewhere, ['w2'], scope).casts.size).toBe(0)
  })

  it('counts only the marked command when one terminal holds a marked and a personal-domain command', () => {
    const scope = { targets: ['10.0.0.1'], excludeTargets: [], personalDomains: ['personal.test'] }
    const rows = [session('s1', 't1', '/p/casts/term-1.cast'), command('w1', 't1'),
      { ...(command('w2', 't1') as object), targetId: 'personal.test' }]
    expect(held(rows, ['w1'], scope).casts.get('term-1.cast')).toBe(1)
  })

  it('flags every part of a recording whose root holds a withheld row', () => {
    const rows = [session('s1', 't1', '/p/casts/term-1.cast'), command('w1', 't1', castRef('term-1.cast'))]
    const listed = listExportAttachments(dir, [], { withheld: held(rows, ['w1']) })
    expect(listed.find((r) => r.id === 'casts/term-1.cast')).toMatchObject({ status: 'contains-withheld', withheldRows: 1 })
    expect(listed.find((r) => r.id === 'casts/term-1.part000002.cast')).toMatchObject({ status: 'contains-withheld', withheldRows: 1 })
    expect(listed.find((r) => r.id === 'casts/term-2.cast')).toMatchObject({ status: 'included' })
  })

  it('cannot be ticked back, and an exclusion does not relabel it', () => {
    const rows = [session('s1', 't1', '/p/casts/term-1.cast'), command('w1', 't1')]
    const listed = listExportAttachments(dir, rows as never, {
      withheld: held(rows, ['w1']), bounded: true,
      include: new Set(['casts/term-1.cast']), exclude: new Set(['casts/term-1.cast'])
    })
    expect(listed.find((r) => r.id === 'casts/term-1.cast')).toMatchObject({ status: 'contains-withheld', withheldRows: 1 })
  })

  it('leaves a missing recording missing', () => {
    const rows = [session('s1', 't1', '/p/casts/gone.cast'), command('w1', 't1')]
    const listed = listExportAttachments(dir, rows as never, { withheld: held(rows, ['w1']) })
    expect(listed.find((r) => r.id === 'casts/gone.cast')).toMatchObject({ status: 'missing' })
    expect('withheldRows' in listed.find((r) => r.id === 'casts/gone.cast')!).toBe(false)
  })

  it('leaves a recording with nothing withheld exactly as it was, with no count', () => {
    const rows = [session('s1', 't1', '/p/casts/term-1.cast'), command('w1', 't9')]
    const listed = listExportAttachments(dir, rows as never, { withheld: held(rows, ['w1']) })
    expect(listed).toEqual(listExportAttachments(dir, rows as never))
    expect('withheldRows' in listed.find((r) => r.id === 'casts/term-1.cast')!).toBe(false)
  })

  it('does not list a screenshot a withheld row names', () => {
    const rows = [ev('w1', 'screenshot', '10.0.0.1', { filename: 'a.jpg' })]
    const listed = listExportAttachments(dir, [], { withheld: held(rows, ['w1']) })
    expect(listed.some((r) => r.id === 'screenshots/a.jpg')).toBe(false)
    expect(listed.some((r) => r.id === 'screenshots/b.jpg')).toBe(true)
  })

  // A screenshot row is `agentType === 'screenshot'` with a `filename`, which is
  // how the listing and the counts identify one. A marked row of another kind
  // that happens to carry a filename is a command, and it belongs to the
  // recording it was typed into.
  it('does not read a marked command that carries a filename as a screenshot', () => {
    const rows = [session('s1', 't1', '/p/casts/term-1.cast'),
      ev('w1', 'shell', '10.0.0.1', { subtype: 'command_end', terminalId: 't1', command_id: 'c1', filename: 'a.jpg' }),
      ev('shot', 'screenshot', '10.0.0.1', { filename: 'a.jpg' })]
    const withheld = held(rows, ['w1'])
    expect(withheld.casts.get('term-1.cast')).toBe(1)
    expect(withheld.screenshots.has('a.jpg')).toBe(false)
    // And the screenshot of that name still travels, because nothing withheld names it.
    expect(listExportAttachments(dir, rows as never, { withheld }).some((r) => r.id === 'screenshots/a.jpg')).toBe(true)
  })

  // The plan resolves again on every checkbox toggle in the preview, and the
  // bundle writer asks this once per export. How much of the snapshot that
  // costs is decided by what can be withheld: nothing at all, the screenshot
  // rows, or every row.
  it('reads no more of the snapshot than it can answer from', () => {
    const rows = [session('s1', 't1', '/p/casts/term-1.cast'), command('w1', 't1')]
    const calls: Array<{ agentType: 'screenshot' } | undefined> = []
    const read = (filter?: { agentType: 'screenshot' }): Iterable<unknown> => { calls.push(filter); return rows }
    const empty = { screenshots: new Map(), casts: new Map() }
    const none: DeliveryVerdict = () => null

    // Nothing excluded by the operator: the screenshot rows, once. Any reason can
    // withhold a screenshot, so they are always asked.
    expect(withheldAttachments(read as never, { verdict: none, anyDoNotExport: false })).toEqual(empty)
    expect(calls).toEqual([{ agentType: 'screenshot' }])

    // The operator excluded a row: every row, once, unfiltered.
    calls.length = 0
    withheldAttachments(read as never, { verdict: markedVerdict(['w1']), anyDoNotExport: true })
    expect(calls).toEqual([undefined])
  })

  // A screenshot on a personal domain is the one attachment a personal domain
  // still withholds: its row is left out, and its file would otherwise travel
  // with no row to attribute it to.
  it('withholds a screenshot on a personal domain, reading only the screenshot rows', () => {
    const scope = { targets: ['10.0.0.1'], excludeTargets: [], personalDomains: ['personal.test'] }
    const rows = [ev('shot', 'screenshot', 'personal.test', { filename: 'a.jpg' }),
      ev('shot-ok', 'screenshot', '10.0.0.1', { filename: 'b.jpg' }),
      { ...(command('w1', 't1') as object), targetId: 'personal.test' }]
    const calls: Array<{ agentType: 'screenshot' } | undefined> = []
    const withheld = withheldAttachments((filter) => { calls.push(filter); return rows as never }, { scope, verdict: () => null, anyDoNotExport: false })
    expect([...withheld.screenshots.entries()]).toEqual([['a.jpg', 'personal-domain']])
    expect(withheld.casts.size).toBe(0)
    expect(calls).toEqual([{ agentType: 'screenshot' }])
  })

  // Both verdicts at once, each on its own row: a marked screenshot and an
  // unmarked one on a personal domain. Each file is withheld for its own
  // reason, and the same file name under both reads as the operator's mark —
  // whichever of the two rows is read first. The marked row for `a.jpg` used to
  // be itself on a personal domain, so both of its rows were do-not-export and
  // the precedence was never exercised.
  it('withholds a marked screenshot and a personal-domain one, each for its own reason', () => {
    const scope = { targets: ['10.0.0.1'], excludeTargets: [], personalDomains: ['personal.test'] }
    const personal = (id: string) => ev(id, 'screenshot', 'personal.test', { filename: 'a.jpg' })
    const marked = (id: string) => ev(id, 'screenshot', '10.0.0.1', { filename: 'a.jpg' })
    const b = ev('shot-b', 'screenshot', 'personal.test', { filename: 'b.jpg' })
    const expected = [['a.jpg', 'do-not-export'], ['b.jpg', 'personal-domain']]
    // The personal-domain row first, then the mark.
    expect([...held([personal('shot-personal'), marked('shot-marked'), b], ['shot-marked'], scope).screenshots.entries()].sort()).toEqual(expected)
    // The mark first, then the personal-domain row.
    expect([...held([marked('shot-marked'), personal('shot-personal'), b], ['shot-marked'], scope).screenshots.entries()].sort()).toEqual(expected)
  })
})

// One question, one answer (Spec 077 FR-046). The root rule used to be written
// six times; one of the copies was handed a `casts/<name>` id where the map is
// keyed by the bare name, so a recording that held a withheld command read as
// holding none.
describe('withheldCastCount', () => {
  const held = (casts: Array<[string, number]>): ReturnType<typeof withheldAttachments> =>
    ({ screenshots: new Map(), casts: new Map(casts) })

  it('answers for a bare file name and for a casts/ id alike', () => {
    const set = held([['term-1.cast', 2]])
    expect(withheldCastCount(set, 'term-1.cast')).toBe(2)
    expect(withheldCastCount(set, 'casts/term-1.cast')).toBe(2)
  })

  it('answers for a segment through its root, in both forms', () => {
    const set = held([['term-1.cast', 3]])
    expect(withheldCastCount(set, 'term-1.part000002.cast')).toBe(3)
    expect(withheldCastCount(set, 'casts/term-1.part000002.cast')).toBe(3)
  })

  it('is zero for a recording with nothing withheld, and for no set at all', () => {
    expect(withheldCastCount(held([]), 'term-1.cast')).toBe(0)
    expect(withheldCastCount(held([['term-1.cast', 1]]), 'term-2.cast')).toBe(0)
    expect(withheldCastCount(undefined, 'casts/term-1.cast')).toBe(0)
  })
})

describe('excluding attachments from an export request', () => {
  it('keeps only well-formed bundle paths, sorted and unique, so the fingerprint is stable', () => {
    const req = normalizeExportRequest({
      format: 'bundle',
      excludeAttachments: ['casts/b.cast', 'casts/a.cast', 'casts/a.cast', '../etc/passwd', 'casts/../x', 'events.jsonl', 'screenshots/s.jpg']
    })
    expect(req.excludeAttachments).toEqual(['casts/a.cast', 'casts/b.cast', 'screenshots/s.jpg'])
    expect(isAttachmentId('http-bodies/abc.body')).toBe(true)
    expect(isAttachmentId('manifest.json')).toBe(false)
  })
})

// A screenshot follows its own row, for that row's reason; when two rows naming
// one file disagree the first of do-not-export, cleared, out-of-scope,
// unanswered wins, and a personal domain loses to all four.
describe('withheldAttachments, screenshot reasons', () => {
  const shot = (id: string, target: string): unknown => ev(id, 'screenshot', target, { filename: 'a.jpg' })
  const reasons: Record<string, 'do-not-export' | 'cleared' | 'out-of-scope' | 'unanswered'> = {
    dne: 'do-not-export', clr: 'cleared', oos: 'out-of-scope', ask: 'unanswered'
  }
  const verdict: DeliveryVerdict = (row) => reasons[row.id] ?? null
  const of = (...ids: string[]): string | undefined => withheldAttachments(
    () => ids.map((id) => shot(id, 'personal.test')) as never,
    { verdict, anyDoNotExport: false, scope: { targets: [], excludeTargets: [], personalDomains: ['personal.test'] } }
  ).screenshots.get('a.jpg')

  it('takes the first of the four reasons when rows disagree, whatever the order', () => {
    expect(of('ask', 'oos')).toBe('out-of-scope')
    expect(of('oos', 'ask')).toBe('out-of-scope')
    expect(of('ask', 'clr', 'oos')).toBe('cleared')
    expect(of('ask', 'oos', 'clr', 'dne')).toBe('do-not-export')
  })
  it('lets a personal domain lose to any of them, and withhold a delivered row on one', () => {
    expect(of('plain', 'ask')).toBe('unanswered')
    expect(of('plain')).toBe('personal-domain')
  })
})
