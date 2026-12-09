// Spec 077 T011 (plan D32) — which operation a row belongs to.
//
// A withhold is a statement about an operation, not about the row the operator
// pressed on: a shell command, an HTTP exchange or an AI tool call. `operationKey`
// is that identity, and it is `activityKey`'s where the Activity page already
// has one, so search, the Activity page and a withhold cannot disagree about
// which rows are one thing.
//
// The rows below are hand-built, with the field names the producers really
// write (hooks/shell-common.sh, hooks/redlog-relay.py, hooks/mitmproxy-addon.py,
// the agent tailer and src/core/interrupted-commands.ts). The last block is the
// other question — does the identity hold on rows the pipeline really stored —
// and it is `sqlite.describe`, so it skips on a machine without SQLite.
//
// `activityKey` is pinned here too. The values in BASELINE were taken from
// `origin/main` before this slice touched the file (the method .task-rules.md
// allows: `git show origin/main:…` into a scratch copy, transpiled, called), so
// the hoist of the shell test is shown to change nothing.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { activityKey, operationKey } from '../../src/core/activity-projection'
import { requires } from '../helpers/requires'

vi.mock('electron', () => ({
  shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => '') },
  dialog: { showOpenDialog: vi.fn() }
}))

const sqlite = requires('better-sqlite3')

type Row = Parameters<typeof activityKey>[0]

const ENG = 'eng-1'
const CAP = 'cap-1'

/** A row as the pipeline stores one, with only the fields this slice reads. */
const row = (agentType: string, id: string, data: Record<string, unknown>, sessionId = CAP): Row =>
  ({ id, engagementId: ENG, sessionId, agentType, data })

const shell = (id: string, data: Record<string, unknown>): Row => row('shell', id, data)
const agent = (id: string, data: Record<string, unknown>): Row => row('agent', id, data)
const scanner = (id: string, data: Record<string, unknown>): Row => row('scanner', id, data)

/** The key `operationKey` gives a command, built the way the function builds it. */
const commandKey = (commandId: string): string => JSON.stringify(['op1', 'command', commandId])
/** The key a row has when it is an operation of its own. */
const rowKey = (id: string): string => JSON.stringify(['op1', 'row', id])

// ── The rows, and what each one's activityKey was before this slice ─────────
//
// `activityKey` is a JSON tuple; the values are written out rather than
// recomputed, so a change to the function shows up as a failing case here.

const SHELL_PAIR = JSON.stringify(['pair1', JSON.stringify(['source1', ENG, CAP, 'shell', 'zsh', 't1']), 'c1'])
const TOOL_PAIR = JSON.stringify(['pair1', JSON.stringify(['source1', ENG, CAP, 'agent', 'claude-code', 'conv-1']), 'u1'])
const MESSAGE_SESSION = JSON.stringify(['source1', ENG, CAP, 'agent', 'claude-code', 'conv-1'])

const BASELINE: Array<{ name: string; row: Row; activity: string }> = [
  { name: 'command_start', row: shell('s1', { subtype: 'command_start', command: 'id', command_id: 'c1', shell: 'zsh', terminalId: 't1' }),
    activity: JSON.stringify(['act1', 'command', SHELL_PAIR]) },
  { name: 'command_end', row: shell('e1', { subtype: 'command_end', command: 'id', command_id: 'c1', shell: 'zsh', terminalId: 't1', exit_code: 0 }),
    activity: JSON.stringify(['act1', 'command', SHELL_PAIR]) },
  { name: 'command_output with a terminalId', row: shell('ch1', { subtype: 'command_output', command_id: 'c1', shell: 'zsh', terminalId: 't1', streamed: true, seq: 1, stdout: 'uid=0\n' }),
    activity: JSON.stringify(['act1', 'command', SHELL_PAIR]) },
  // hooks/redlog-relay.py writes the chunk with the command id and nothing that
  // names the terminal, so activityKey cannot pair it and gives it the event arm.
  { name: 'command_output with no terminalId', row: shell('ch2', { subtype: 'command_output', command_id: 'c1', streamed: true, seq: 2, stdout: 'gid=0\n' }),
    activity: JSON.stringify(['act1', 'event', ENG, 'ch2']) },
  { name: 'command_boundary', row: shell('b1', { subtype: 'command_boundary', command_id: 'c1', reason: 'shell-exited', source: 'app-inferred' }),
    activity: JSON.stringify(['act1', 'event', ENG, 'b1']) },
  { name: 'shell row with no command_id', row: shell('s2', { subtype: 'command_start', command: 'pwd', shell: 'zsh', terminalId: 't1' }),
    activity: JSON.stringify(['act1', 'event', ENG, 's2']) },
  { name: 'http_request_start', row: scanner('h1', { subtype: 'http_request_start', flow_id: 'f1', method: 'GET', url: 'https://h.test/', source: 'mitmproxy' }),
    activity: JSON.stringify(['act1', 'http', ENG, CAP, 'scanner', 'mitmproxy', 'f1']) },
  { name: 'http_response', row: scanner('h2', { subtype: 'http_response', flow_id: 'f1', status: 200, source: 'mitmproxy' }),
    activity: JSON.stringify(['act1', 'http', ENG, CAP, 'scanner', 'mitmproxy', 'f1']) },
  { name: 'http_response_chunk', row: scanner('h3', { subtype: 'http_response_chunk', flow_id: 'f1', seq: 1, source: 'mitmproxy' }),
    activity: JSON.stringify(['act1', 'http', ENG, CAP, 'scanner', 'mitmproxy', 'f1']) },
  { name: 'http_error', row: scanner('h4', { subtype: 'http_error', flow_id: 'f1', error: 'reset', source: 'mitmproxy' }),
    activity: JSON.stringify(['act1', 'http', ENG, CAP, 'scanner', 'mitmproxy', 'f1']) },
  { name: 'ws_message', row: scanner('h5', { subtype: 'ws_message', flow_id: 'f1', direction: 'in', source: 'mitmproxy' }),
    activity: JSON.stringify(['act1', 'http', ENG, CAP, 'scanner', 'mitmproxy', 'f1']) },
  { name: 'websocket_end', row: scanner('h6', { subtype: 'websocket_end', flow_id: 'f1', source: 'mitmproxy' }),
    activity: JSON.stringify(['act1', 'http', ENG, CAP, 'scanner', 'mitmproxy', 'f1']) },
  { name: 'http row with no flow_id', row: scanner('h7', { subtype: 'http_request_start', method: 'GET', url: 'https://h.test/', source: 'mitmproxy' }),
    activity: JSON.stringify(['act1', 'event', ENG, 'h7']) },
  { name: 'tcp_end', row: scanner('h8', { subtype: 'tcp_end', flow_id: 'f1', host: 'h.test', port: 443 }),
    activity: JSON.stringify(['act1', 'event', ENG, 'h8']) },
  { name: 'dns_query', row: row('dns', 'd1', { subtype: 'dns_query', flow_id: 'f1', query_name: 'h.test' }),
    activity: JSON.stringify(['act1', 'event', ENG, 'd1']) },
  { name: 'http_request_dropped', row: scanner('h9', { subtype: 'http_request_dropped', flow_id: 'f1', method: 'GET', url: 'https://h.test/' }),
    activity: JSON.stringify(['act1', 'event', ENG, 'h9']) },
  { name: 'tool_call', row: agent('t1', { subtype: 'tool_call', agent: 'claude-code', session_id: 'conv-1', tool_use_id: 'u1', tool_name: 'Bash' }),
    activity: JSON.stringify(['act1', 'tool', TOOL_PAIR]) },
  { name: 'tool_result', row: agent('t2', { subtype: 'tool_result', agent: 'claude-code', session_id: 'conv-1', tool_use_id: 'u1' }),
    activity: JSON.stringify(['act1', 'tool', TOOL_PAIR]) },
  { name: 'tool_interrupted', row: agent('t3', { subtype: 'tool_interrupted', agent: 'claude-code', session_id: 'conv-1', tool_use_id: 'u1' }),
    activity: JSON.stringify(['act1', 'tool', TOOL_PAIR]) },
  { name: 'tool row with no tool_use_id', row: agent('t4', { subtype: 'tool_call', agent: 'claude-code', session_id: 'conv-1', tool_name: 'Bash' }),
    activity: JSON.stringify(['act1', 'event', ENG, 't4']) },
  { name: 'user_message', row: agent('m1', { subtype: 'user_message', agent: 'claude-code', session_id: 'conv-1', transcript_uuid: 'tr-1' }),
    activity: JSON.stringify(['act1', 'message', MESSAGE_SESSION, 'tr-1']) },
  { name: 'marker', row: row('marker', 'k1', { subtype: 'marker', title: 'a note' }),
    activity: JSON.stringify(['act1', 'event', ENG, 'k1']) },
  { name: 'system row', row: row('system', 'y1', { subtype: 'scope_violation', distance: 'in_scope' }),
    activity: JSON.stringify(['act1', 'event', ENG, 'y1']) }
]

const byName = (name: string): Row => {
  const found = BASELINE.find((entry) => entry.name === name)
  if (!found) throw new Error(`no row named ${name}`)
  return found.row
}

describe('activityKey is unchanged by this slice', () => {
  it.each(BASELINE)('$name keeps the key it had on origin/main', ({ row: r, activity }) => {
    expect(activityKey(r)).toBe(activity)
  })
})

describe('operationKey: a shell command is one operation', () => {
  it('gives command_start, command_end and command_output of one command_id one key', () => {
    const keys = ['command_start', 'command_end', 'command_output with a terminalId']
      .map((name) => operationKey(byName(name)))
    expect(new Set(keys).size).toBe(1)
    expect(keys[0]).toBe(commandKey('c1'))
  })

  it('gives a command_output row with no terminalId its command’s key, though activityKey could not pair it', () => {
    // The row activityKey calls an event is still the command's output, and a
    // withhold that left it behind would deliver the text the operator kept out.
    expect(activityKey(byName('command_output with no terminalId'))).not.toBe(activityKey(byName('command_end')))
    expect(operationKey(byName('command_output with no terminalId'))).toBe(commandKey('c1'))
  })

  it('keeps another command_id out of the operation', () => {
    expect(operationKey(shell('s3', { subtype: 'command_start', command: 'whoami', command_id: 'c2', shell: 'zsh', terminalId: 't1' })))
      .toBe(commandKey('c2'))
  })

  it('makes a shell row with no command_id an operation of its own', () => {
    expect(operationKey(byName('shell row with no command_id'))).toBe(rowKey('s2'))
  })

  it('makes a command_boundary row an operation of its own, as it is today', () => {
    // Today's behaviour, not a requirement: the row carries the command's id
    // and is not in SHELL, so it is not part of the command it describes.
    expect(operationKey(byName('command_boundary'))).toBe(rowKey('b1'))
  })
})

describe('operationKey: an HTTP exchange is one operation', () => {
  const flow = ['http_request_start', 'http_response', 'http_response_chunk', 'http_error', 'ws_message', 'websocket_end']

  it('gives every row of one flow one key', () => {
    const keys = flow.map((name) => operationKey(byName(name)))
    expect(new Set(keys).size).toBe(1)
  })

  it('keeps another flow_id out of the exchange', () => {
    const other = scanner('h10', { subtype: 'http_response', flow_id: 'f2', status: 200, source: 'mitmproxy' })
    expect(operationKey(other)).not.toBe(operationKey(byName('http_response')))
  })

  it('keeps the same flow_id in another capture session out of the exchange', () => {
    const elsewhere = row('scanner', 'h11', { subtype: 'http_response', flow_id: 'f1', status: 200, source: 'mitmproxy' }, 'cap-2')
    expect(operationKey(elsewhere)).not.toBe(operationKey(byName('http_response')))
  })

  it('makes an HTTP row with no flow_id an operation of its own', () => {
    expect(operationKey(byName('http row with no flow_id'))).toBe(rowKey('h7'))
  })

  it('makes tcp_*, dns_* and http_request_dropped rows their own operation, though they carry the flow_id', () => {
    // D32 rejected option (c): these are not exchanges, so a withhold on one
    // flow's exchange does not reach them.
    for (const name of ['tcp_end', 'dns_query', 'http_request_dropped']) {
      expect(operationKey(byName(name)), name).toBe(rowKey(String(byName(name).id)))
    }
  })
})

describe('operationKey: an AI tool call is one operation', () => {
  it('gives tool_call, tool_result and tool_interrupted of one tool_use_id one key', () => {
    const keys = ['tool_call', 'tool_result', 'tool_interrupted'].map((name) => operationKey(byName(name)))
    expect(new Set(keys).size).toBe(1)
  })

  it('keeps the same tool_use_id in another AI session out of the operation', () => {
    const elsewhere = agent('t5', { subtype: 'tool_result', agent: 'claude-code', session_id: 'conv-2', tool_use_id: 'u1' })
    expect(operationKey(elsewhere)).not.toBe(operationKey(byName('tool_result')))
  })

  it('makes a tool row with no tool_use_id an operation of its own', () => {
    expect(operationKey(byName('tool row with no tool_use_id'))).toBe(rowKey('t4'))
  })

  it('never puts a shell command row in a tool call’s operation', () => {
    // A shell row that carries the tool's id is still a command row.
    const shellWithToolId = shell('s4', { subtype: 'command_start', command: 'id', command_id: 'u1', shell: 'zsh', terminalId: 't1' })
    expect(operationKey(shellWithToolId)).not.toBe(operationKey(byName('tool_call')))
  })
})

describe('operationKey: a message is its own operation', () => {
  it('gives two messages of one transcript different keys', () => {
    const second = agent('m2', { subtype: 'assistant_message', agent: 'claude-code', session_id: 'conv-1', transcript_uuid: 'tr-1' })
    expect(activityKey(second)).toBe(activityKey(byName('user_message')))
    expect(operationKey(second)).not.toBe(operationKey(byName('user_message')))
  })
})

describe('operationKey: an id is opaque', () => {
  // Ids are never trimmed, lowercased or joined with a delimiter. Two ids that
  // differ only in case, or only by surrounding whitespace, name two different
  // things, and a key that folded them would withhold a row nobody marked.

  it('keeps two command ids that differ only in case apart', () => {
    const lower = shell('s5', { subtype: 'command_start', command: 'id', command_id: 'c1', shell: 'zsh', terminalId: 't1' })
    const upper = shell('s6', { subtype: 'command_start', command: 'id', command_id: 'C1', shell: 'zsh', terminalId: 't1' })
    expect(operationKey(lower)).not.toBe(operationKey(upper))
  })

  it('keeps two command ids that differ only by surrounding whitespace apart', () => {
    const plain = shell('s7', { subtype: 'command_start', command: 'id', command_id: 'c1', shell: 'zsh', terminalId: 't1' })
    const padded = shell('s8', { subtype: 'command_start', command: 'id', command_id: ' c1', shell: 'zsh', terminalId: 't1' })
    expect(operationKey(plain)).not.toBe(operationKey(padded))
  })

  it('keeps two flow ids that differ only in case apart', () => {
    const lower = scanner('h12', { subtype: 'http_response', flow_id: 'f1', status: 200, source: 'mitmproxy' })
    const upper = scanner('h13', { subtype: 'http_response', flow_id: 'F1', status: 200, source: 'mitmproxy' })
    expect(operationKey(lower)).not.toBe(operationKey(upper))
  })

  it('keeps two flow ids that differ only by surrounding whitespace apart', () => {
    const plain = scanner('h14', { subtype: 'http_response', flow_id: 'f1', status: 200, source: 'mitmproxy' })
    const padded = scanner('h15', { subtype: 'http_response', flow_id: ' f1', status: 200, source: 'mitmproxy' })
    expect(operationKey(plain)).not.toBe(operationKey(padded))
  })

  it('keeps two tool_use_ids that differ only in case apart', () => {
    const lower = agent('t6', { subtype: 'tool_result', agent: 'claude-code', session_id: 'conv-1', tool_use_id: 'u1' })
    const upper = agent('t7', { subtype: 'tool_result', agent: 'claude-code', session_id: 'conv-1', tool_use_id: 'U1' })
    expect(operationKey(lower)).not.toBe(operationKey(upper))
  })

  it('keeps two tool_use_ids that differ only by surrounding whitespace apart', () => {
    const plain = agent('t8', { subtype: 'tool_result', agent: 'claude-code', session_id: 'conv-1', tool_use_id: 'u1' })
    const padded = agent('t9', { subtype: 'tool_result', agent: 'claude-code', session_id: 'conv-1', tool_use_id: ' u1' })
    expect(operationKey(plain)).not.toBe(operationKey(padded))
  })
})

describe('operationKey: the identity is shared with activityKey, not copied', () => {
  it.each(BASELINE.filter((entry) => ['http', 'tool'].includes((JSON.parse(entry.activity) as unknown[])[1] as string)))(
    '$name answers with activityKey’s own string',
    ({ row: r }) => {
      expect(operationKey(r)).toBe(activityKey(r))
    })
})

// ── The floor, on rows the pipeline really stored ──────────────────────────
//
// FR-008: a withhold must never cover less than the pairing the do_not_export
// side table had. That table paired rows by `command_id` alone (db/do-not-export.ts,
// removed in slice D7b), and what it reported as withheld for each of the shapes
// below was printed from the last build that had it and is frozen here as its
// answers: the ids a mark on the named row left out. The mark is now the
// delivery mark the inspector's toggle writes, and every id the table withheld
// must still be `isExcluded`. So for every shape: the frozen rows are all
// excluded, and every row that is excluded shares the marked row's
// operationKey — otherwise a mark set today would leak a row tomorrow.

if (sqlite.ok) {
  const dbMod = await import('../../src/core/db/index')
  const write = await import('../../src/core/db/event-write')
  const queries = await import('../../src/core/db/event-queries')
  const { excludeRow, excludedAmong } = await import('../helpers/operator-exclusion')

  sqlite.describe('a mark set today withholds rows that share one operationKey', () => {
    let dir = ''
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-opkey-'))
      dbMod.initDB(dir)
    })
    afterEach(() => {
      dbMod.closeDB()
      fs.rmSync(dir, { recursive: true, force: true })
    })

    /** Rows written the way the shell hook writes them, through insertEvent. */
    const ins = (data: Record<string, unknown>): string => {
      const event = write.insertEvent('shell', data, { engagementId: 'eng', operatorId: 'op' })
      expect(event, JSON.stringify(data)).not.toBeNull()
      return event!.id
    }

    /** The mark on `markedId` leaves out exactly the frozen `floor` (the rows
     *  the side table withheld, which `candidates` includes), and every one of
     *  them shares the marked row's operationKey. */
    const expectOneOperation = (markedId: string, floor: string[], candidates: string[]): void => {
      excludeRow(markedId)
      const marked = queries.queryEventById(markedId)
      expect(marked, markedId).not.toBeNull()
      const key = operationKey(marked!)
      const withheld = excludedAmong(candidates)
      expect(withheld.length, 'the mark withheld nothing').toBeGreaterThan(0)
      expect(withheld, 'the mark covers less than the side table did').toEqual([...floor].sort())
      for (const id of withheld) {
        const event = queries.queryEventById(id)
        expect(event, id).not.toBeNull()
        expect(operationKey(event!), `${id} is withheld but is not in ${markedId}'s operation`).toBe(key)
      }
    }

    it('a command marked on its end row: start, end and output are one operation', () => {
      const start = ins({ subtype: 'command_start', command: 'nmap -sV client.example', command_id: 'c1', shell: 'zsh', terminalId: 't1' })
      const end = ins({ subtype: 'command_end', command: 'nmap -sV client.example', command_id: 'c1', shell: 'zsh', terminalId: 't1', exit_code: 0 })
      const output = ins({ subtype: 'command_output', command_id: 'c1', streamed: true, seq: 1, stdout: 'open 22\n' })
      // Frozen: the table withheld three rows, start, end and the output.
      expectOneOperation(end, [start, end, output], [start, end, output])
    })

    it('a command marked while it ran: the output written before the end is one operation', () => {
      const start = ins({ subtype: 'command_start', command: 'nmap -p- 10.0.0.9 &', command_id: 'c2', shell: 'zsh', terminalId: 't1' })
      const output = ins({ subtype: 'command_output', command_id: 'c2', streamed: true, seq: 1, stdout: 'open 22\n' })
      // Frozen: two rows, the start and the output.
      expectOneOperation(start, [start, output], [start, output])
    })

    it('a command whose output row names no terminal: still one operation', () => {
      // The shape that decides this slice's command key: the chunk is written
      // by hooks/redlog-relay.py with the command id and no terminalId.
      const start = ins({ subtype: 'command_start', command: 'cat /root/secret.txt', command_id: 'c3', shell: 'zsh', terminalId: 't1' })
      const output = ins({ subtype: 'command_output', command_id: 'c3', streamed: true, seq: 1, stdout: 'token\n' })
      // Frozen: two rows, the start and the output.
      expectOneOperation(start, [start, output], [start, output])
    })

    it('a command row with no command_id: the mark is one row, and one operation', () => {
      const start = ins({ subtype: 'command_start', command: 'pwd', shell: 'zsh', terminalId: 't1' })
      // Frozen: the marked row alone.
      expectOneOperation(start, [start], [start])
    })
  })
}
