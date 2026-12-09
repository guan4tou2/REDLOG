import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initDB, closeDB, getDB } from '../src/core/db/index'
import { storeBody } from '../src/core/http-body-store'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { parseQuery } from '../src/core/query/contract'
import { queryActivityPage, queryActivityMembers, queryActivityMatchingIds } from '../src/core/db/activity-queries'
import type { ActivityRequest } from '../src/core/activity-contract'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-activity-')); initDB(dir) })
afterEach(() => { closeHttpBodyIndex(); closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })
function add(id: string, ts: number, type: string, data: Record<string, unknown>, opts: { tier?: 'chained' | 'logged'; project?: string; binding?: string; target?: string } = {}): void {
  const table = opts.tier === 'logged' ? 'events_logged' : 'events'
  getDB().prepare(`INSERT INTO ${table} (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,source_ip,target_id,data,created_at${table === 'events' ? ',hash,prev_hash' : ''})
    VALUES (?,?,?,?,?,?,?,'host',NULL,?,?,?${table === 'events' ? ", 'fixture-hash', NULL" : ''})`).run(
    id, ts, opts.project ?? 'eng', opts.binding ?? 'binding', 'operator', type, String(data.subtype ?? ''), opts.target ?? null, JSON.stringify(data), ts)
}
const tool = (subtype: string, id: string, more: Record<string, unknown> = {}) => ({ subtype, agent: 'claude-code', session_id: 'conversation', tool_use_id: id, ...more })
function request(query = '', extra: Partial<ActivityRequest> = {}): ActivityRequest {
  const parsed = parseQuery(query); if (!parsed.ok) throw new Error('bad fixture query')
  return { projectId: 'eng', parsed: parsed.parsed, ...extra }
}

describe('Activity project query', () => {
  it('binds paging to saved-body coverage inside its dataset boundary', () => {
    const makeRef=(text:string)=>storeBody({data:text,encoding:'text',size:text.length,sha256:''})!
    const ref=makeRef('unrelated saved output')
    add('first-inline',30,'marker',{title:'needle'})
    add('second-inline',20,'marker',{title:'needle'})
    add('body-owner',10,'shell',{subtype:'command_end',command_id:'body',stdout_ref:ref})
    const req=request('needle',{limit:1}),first=queryActivityPage(req)
    add('later-body',40,'shell',{subtype:'command_end',command_id:'later',stdout_ref:makeRef('another body')})
    expect(queryActivityPage({...req,cursor:first.nextCursor}).items).toHaveLength(1)
    fs.unlinkSync(path.join(dir,'http-bodies',ref.file))
    expect(()=>queryActivityPage({...req,cursor:first.nextCursor})).toThrow(/coverage changed/)
  })

  it('can show matching source rows first without dropping paged context', () => {
    add('call-first', 10, 'agent', tool('tool_call', 'M', { tool_name: 'Bash', tool_input: { command: 'id' } }))
    add('result-last', 20, 'agent', tool('tool_result', 'M', { output: 'needle' }))
    const req = request('needle'), page = queryActivityPage(req)
    const detail = { ...req, ref: page.items[0], snapshot: page.snapshot, matchesFirst: true, limit: 1 }
    const first = queryActivityMembers(detail)
    expect(first.items.map(r => r.event.id)).toEqual(['result-last'])
    const next = queryActivityMembers({ ...detail, cursor: first.nextCursor })
    expect(next.items.map(r => r.event.id)).toEqual(['call-first'])
    expect(next.hasMore).toBe(false)
    expect(() => queryActivityMembers({ ...detail, matchesFirst: false, cursor: first.nextCursor })).toThrow(/cursor|query/)
  })

  it('keeps one stable ID when a Result precedes or follows its Call', () => {
    add('result', 200, 'agent', tool('tool_result', 'T', { output: 'answer' }))
    const alone = queryActivityPage(request()).items[0]
    expect(alone.id).toMatch(/^act1:[a-f0-9]{64}$/)
    expect(alone.state).toBe('result-only')
    add('call', 100, 'agent', tool('tool_call', 'T', { tool_name: 'Bash', tool_input: { command: 'id' } }))
    const paired = queryActivityPage(request()).items[0]
    expect(paired.id).toBe(alone.id)
    expect(paired.state).toBe('paired')
    expect(paired.anchor.id).toBe('call')
    expect(paired.sourcePreview.ids.sort()).toEqual(['call', 'result'])
    expect(getDB().prepare('SELECT hash FROM events WHERE id=?').get('result')).toEqual({ hash: 'fixture-hash' })
  })

  it('groups before paging and separates matching rows from source context', () => {
    for (let i = 0; i < 5; i++) {
      add(`c${i}`, 100 + i, 'agent', tool('tool_call', `T${i}`, { tool_name: 'Read', tool_input: { path: 'file' } }))
      add(`r${i}`, 500 + i, 'agent', tool('tool_result', `T${i}`, { output: 'needle' }))
    }
    let page = queryActivityPage(request('needle', { limit: 2 })); const ids: string[] = []
    expect(page.totalGroups).toBe(5); expect(page.totalMatches).toBe(5)
    do {
      ids.push(...page.items.map(a => a.id))
      for (const a of page.items) { expect(a.matchedCount).toBe(1); expect(a.contextCount).toBe(1); expect(a.anchor.data.tool_name).toBe('Read') }
      if (!page.nextCursor) break
      page = queryActivityPage(request('needle', { limit: 2, cursor: page.nextCursor }))
    } while (true)
    expect(ids).toHaveLength(5); expect(new Set(ids).size).toBe(5)
  })

  it('resolves all matching rows at the displayed boundary for a delivery mark', () => {
    add('first', 12, 'marker', { title: 'needle' })
    add('second', 13, 'marker', { title: 'needle' })
    add('context', 11, 'marker', { title: 'unrelated' })
    const req = request('needle', { limit: 1 })
    const shown = queryActivityPage(req)
    add('later-match', 14, 'marker', { title: 'needle' })
    expect(shown.items).toHaveLength(1)
    expect(queryActivityMatchingIds({ ...req, snapshot: shown.snapshot }, shown.matchKey).sort()).toEqual(['first', 'second'])
    const changed = request('unrelated', { snapshot: shown.snapshot })
    expect(() => queryActivityMatchingIds(changed, shown.matchKey)).toThrow(/filters or search index changed/)
  })

  it('freezes pages across new and late data, but a refresh updates the original group', () => {
    add('a', 100, 'agent', tool('tool_call', 'A', { tool_name: 'Bash' }))
    add('b', 200, 'agent', tool('tool_call', 'B', { tool_name: 'Read' }))
    const first = queryActivityPage(request('', { limit: 1 }))
    add('new', 300, 'marker', { title: 'new' })
    add('late', 500, 'agent', tool('tool_result', 'A', { output: 'late' }))
    const next = queryActivityPage(request('', { limit: 1, cursor: first.nextCursor }))
    expect(next.totalGroups).toBe(2); expect(next.items[0].state).toBe('call-only'); expect(next.hasMore).toBe(false)
    const refreshed = queryActivityPage(request())
    expect(refreshed.items.find(a => a.id === next.items[0].id)?.state).toBe('paired')
    expect(refreshed.totalGroups).toBe(3)
  })

  it('does not merge a different provider, source Session, binding or project', () => {
    add('call', 100, 'agent', tool('tool_call', 'T', { tool_name: 'Bash' }))
    add('provider', 200, 'agent', tool('tool_result', 'T', { agent: 'codex', output: 'other provider' }))
    add('session', 300, 'agent', tool('tool_result', 'T', { session_id: 'other', output: 'other session' }))
    add('binding', 400, 'agent', tool('tool_result', 'T', { output: 'other binding' }), { binding: 'other' })
    add('project', 500, 'agent', tool('tool_result', 'T', { output: 'foreign' }), { project: 'other' })
    const page = queryActivityPage(request())
    expect(page.totalGroups).toBe(4); expect(page.totalMatches).toBe(4)
    expect(new Set(page.items.map(a => a.id)).size).toBe(4)
  })

  it('keeps conflicts and unknown orphan Events rather than choosing the last result', () => {
    add('c', 100, 'agent', tool('tool_call', 'T', { tool_name: 'Bash' }))
    add('r1', 200, 'agent', tool('tool_result', 'T', { output: 'first' }))
    add('r2', 300, 'agent', tool('tool_result', 'T', { output: 'conflict' }))
    add('unknown1', 400, 'shell', { subtype: 'command_start', pid: 7, command: 'ls' })
    add('unknown2', 500, 'shell', { subtype: 'command_end', pid: 7, command: 'ls' })
    const page = queryActivityPage(request())
    expect(page.totalGroups).toBe(3)
    expect(page.items.find(a => a.kind === 'tool')?.state).toBe('conflicted')
    expect(page.items.find(a => a.kind === 'tool')?.sourceCount).toBe(3)
  })

  it('reads both tiers, keeps HTTP exchange identity, and applies filters before grouping totals', () => {
    add('req', 100, 'scanner', { subtype: 'http_request_start', flow_id: 'F', url: 'https://a.test/' }, { tier: 'logged', target: 'a.test' })
    add('res', 200, 'scanner', { subtype: 'http_response', flow_id: 'F', status: 200 }, { tier: 'logged', target: 'a.test' })
    add('other', 300, 'marker', { title: 'other' }, { target: 'b.test' })
    const page = queryActivityPage(request('', { filter: { targetId: 'A.TEST' } }))
    expect(page.totalGroups).toBe(1); expect(page.totalMatches).toBe(2)
    expect(page.items[0]).toMatchObject({ kind: 'http', state: 'paired', sourceCount: 2 })
    expect(queryActivityPage(request('', { filter: { tier: 'chained' } })).totalGroups).toBe(1)
  })

  it('bounds member previews without losing full group membership or original match location', () => {
    add('c', 100, 'agent', tool('tool_call', 'T', { tool_name: 'Bash' }))
    for (let i = 0; i < 125; i++) add(`r${i}`, 200 + i, 'agent', tool('tool_result', 'T', { output: `needle ${i}` }))
    const page = queryActivityPage(request('needle'))
    const a = page.items[0]
    expect(a.sourceCount).toBe(126); expect(a.sourcePreview.hasMore).toBe(true)
    let members = queryActivityMembers({ ...request('needle'), snapshot: page.snapshot, ref: a, limit: 30 })
    const ids: string[] = []; let matches = 0
    do {
      ids.push(...members.items.map(m => m.event.id)); matches += members.items.filter(m => m.matched).length
      if (!members.nextCursor) break
      members = queryActivityMembers({ ...request('needle'), snapshot: page.snapshot, ref: a, limit: 30, cursor: members.nextCursor })
    } while (true)
    expect(new Set(ids).size).toBe(126); expect(matches).toBe(125)
  })

  it('rejects changed query/project cursors and source retention instead of returning a partial success', () => {
    add('a', 100, 'marker', { title: 'needle' }); add('b', 200, 'marker', { title: 'needle' })
    const page = queryActivityPage(request('needle', { limit: 1 }))
    expect(() => queryActivityPage(request('different', { cursor: page.nextCursor }))).toThrow(/cursor|query/i)
    expect(() => queryActivityPage(request('needle', { projectId: 'other', cursor: page.nextCursor }))).toThrow(/cursor|project/i)
    expect(() => queryActivityPage(request('', { cursor: 'broken' }))).toThrow(/cursor/i)
    // Retention fixture: an authorized deletion is a changed source dataset.
    getDB().exec('DROP TRIGGER IF EXISTS events_no_delete')
    for (const trigger of getDB().prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='events' AND sql LIKE '%BEFORE DELETE%'").all() as { name: string }[]) getDB().exec(`DROP TRIGGER "${trigger.name}"`)
    getDB().prepare('DELETE FROM events WHERE id=?').run('a')
    expect(() => queryActivityPage(request('needle', { cursor: page.nextCursor }))).toThrow(/dataset|changed|retention/i)
  })
  it('classifies known AI tool schemas without turning unknown names or browsing into shell observations', () => {
    const cases = [
      ['claude-code', 'Bash', 'execute', 'command'], ['claude-code', 'Read', 'file-read', 'conversation'],
      ['claude-code', 'Edit', 'file-write', 'conversation'], ['claude-code', 'Grep', 'search', 'conversation'],
      ['claude-code', 'WebFetch', 'browse', 'conversation'], ['claude-code', 'ReadBashSecret', 'unknown', 'conversation'],
      ['codex', 'functions.exec_command', 'execute', 'command'], ['codex', 'functions.apply_patch', 'file-write', 'conversation'],
      ['codex', 'web.run', 'browse', 'conversation'], ['codex', 'Bash', 'unknown', 'conversation']
    ]
    cases.forEach(([agent, name], i) => {
      add(`tool-c${i}`, i * 2, 'agent', tool('tool_call', `T${i}`, { agent, tool_name: name }))
      add(`tool-r${i}`, i * 2 + 1, 'agent', tool('tool_result', `T${i}`, { agent, output: 'needle' }))
    })
    const all = queryActivityPage(request('needle'))
    for (const [i, [provider, , toolAction, action]] of cases.entries()) {
      expect(all.items.find(a => a.anchor.id === `tool-c${i}`)).toMatchObject({ provider, toolAction, action, matchedCount: 1, contextCount: 1 })
    }
    const commands = queryActivityPage(request('needle', { activityFilter: { actions: ['command'], providers: ['claude-code', 'codex'] } }))
    expect(commands.totalGroups).toBe(2); expect(commands.totalMatches).toBe(2)
    const read = queryActivityPage(request('needle', { activityFilter: { toolActions: ['file-read'] } }))
    expect(read.items.map(a => a.anchor.data.tool_name)).toEqual(['Read'])
    expect(queryActivityPage(request('needle', { activityFilter: { actions: ['network'] } })).totalGroups).toBe(0)
  })

  it('routes a scope violation to the security action and leaves the other system rows where they were', () => {
    add('sys-a', 10, 'system', { subtype: 'session_start' })
    add('viol', 20, 'system', { subtype: 'scope_violation', target: 'evil.example', distance: 'outside' })
    add('sys-b', 30, 'process', { subtype: 'process_start' })
    add('mark', 40, 'marker', { title: 'm' })
    const all = queryActivityPage(request())
    expect(all.items.map(a => [a.anchor.id, a.action])).toEqual([
      ['mark', 'evidence'], ['sys-b', 'system'], ['viol', 'security'], ['sys-a', 'system']
    ])
    const ids = (action: string): string[] => queryActivityPage(request('', { activityFilter: { actions: [action] } })).items.map(a => a.anchor.id)
    expect(ids('security')).toEqual(['viol'])
    expect(ids('system')).toEqual(['sys-b', 'sys-a'])
    expect(queryActivityPage(request('', { activityFilter: { actions: ['system'] } })).totalGroups).toBe(2)
  })

  it('keeps an in-scope tally row out of security: it shares the subtype but is not a violation', () => {
    add('tally', 10, 'system', { subtype: 'scope_violation', target: 'ok.example', distance: 'in_scope' })
    add('viol', 20, 'system', { subtype: 'scope_violation', target: 'evil.example', distance: 'outside' })
    const all = queryActivityPage(request())
    expect(all.items.map(a => [a.anchor.id, a.action])).toEqual([['viol', 'security'], ['tally', 'system']])
  })

  it('rejects invalid typed Activity filters instead of implying that nothing matches', () => {
    expect(() => queryActivityPage(request('', { activityFilter: { actions: ['typo'] as never } }))).toThrow(/filter/i)
    expect(() => queryActivityPage(request('', { activityFilter: { states: ['running'] as never } }))).toThrow(/filter/i)
    expect(() => queryActivityPage(request('', { activityFilter: { toolActions: ['bash'] as never } }))).toThrow(/filter/i)
  })

  it('refreshes the projection after retention and a failed stale read', () => {
    add('old', 100, 'marker', { title: 'old' })
    const before = queryActivityPage(request())
    for (const trigger of getDB().prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='events' AND sql LIKE '%BEFORE DELETE%'").all() as { name: string }[]) getDB().exec(`DROP TRIGGER "${trigger.name}"`)
    getDB().prepare('DELETE FROM events WHERE id=?').run('old')
    add('replacement', 200, 'marker', { title: 'new' })
    expect(() => queryActivityMembers({ ...request(), ref: before.items[0], snapshot: before.snapshot })).toThrow(/changed|retention/)
    const refreshed = queryActivityPage(request())
    expect(refreshed.items.map(a => a.anchor.id)).toEqual(['replacement'])
    expect(refreshed.totalMatches).toBe(1)
    expect(queryActivityPage(request()).items[0].id).toBe(refreshed.items[0].id)
  })

  it('requires the confirmed snapshot when opening source context', () => {
    add('row',100,'marker',{title:'example'})
    const page=queryActivityPage(request())
    expect(() => queryActivityMembers({...request(),ref:page.items[0]} as never)).toThrow(/snapshot/i)
  })

  it('survives a corrupt payload row, and preserves IDs across project reopen', () => {
    add('first',100,'marker',{title:'first'})
    const first=queryActivityPage(request()).items[0].id
    add('second',200,'marker',{title:'second'})
    // #548: a readable SQLite row whose `data` is not an object used to throw
    // from the projection, which failed the page for every other row too —
    // permanently, because the chain is append-only. The row is now projected
    // with an empty payload: it still appears, so the operator can see that
    // something is there, and the other rows are unaffected.
    getDB().exec(`INSERT INTO events (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,data,created_at,hash)
      VALUES ('corrupt',300,'eng','binding','operator','marker','marker','host','"str"',300,'fixture-hash')`)
    const withCorrupt = queryActivityPage(request())
    expect(withCorrupt.totalGroups).toBe(3)
    expect(withCorrupt.items.map(a=>a.anchor.id)).toContain('corrupt')
    closeDB(); initDB(dir)
    const reopened=queryActivityPage(request())
    expect(reopened.items.map(a=>a.anchor.id)).toEqual(['corrupt','second','first'])
    expect(reopened.items.find(a=>a.anchor.id==='first')?.id).toBe(first)
  })

})

it('pages stored source sessions before rendering and separates provider/capture namespaces', async () => {
  const {querySourceSessions}=await import('../src/core/source-sessions')
  for(let i=0;i<105;i++) add(`session-${i}`,i,'agent',tool('assistant_message','unused',{session_id:`session-${i}`,full:'saved'}))
  add('same-other-provider',200,'agent',tool('assistant_message','unused',{session_id:'session-0',agent:'codex'}))
  add('same-other-capture',201,'agent',tool('assistant_message','unused',{session_id:'session-0'}),{binding:'capture-b'})
  add('other-project',300,'agent',tool('assistant_message','unused',{session_id:'private'}),{project:'other'})
  add('unidentified',400,'agent',{subtype:'assistant_message',full:'unknown'})
  const first=querySourceSessions({projectId:'eng',kind:'agent',limit:50})
  expect(first.total).toBe(107)
  expect(first.hasMore).toBe(true)
  expect(first.items[0].lastAt).toBe(201)
  add('after-boundary',500,'agent',tool('assistant_message','unused',{session_id:'late'}))
  const second=querySourceSessions({projectId:'eng',kind:'agent',limit:50,cursor:first.nextCursor!})
  const third=querySourceSessions({projectId:'eng',kind:'agent',limit:50,cursor:second.nextCursor!})
  expect(new Set([...first.items,...second.items,...third.items].map(item=>item.token)).size).toBe(107)
  expect(third.hasMore).toBe(false)
  expect(second.items[0].lastAt).toBeLessThanOrEqual(first.items.at(-1)!.lastAt)
  expect(()=>querySourceSessions({projectId:'other',kind:'agent',cursor:first.nextCursor!})).toThrow(/cursor|project/)
})

it('uses a picked source Session in the same query engine as events and export', async()=>{
  const {querySourceSessions}=await import('../src/core/source-sessions')
  const {executeEventQuery}=await import('../src/core/db/event-queries')
  add('claude',1,'agent',tool('assistant_message','unused',{full:'saved'}))
  add('codex',2,'agent',tool('assistant_message','unused',{agent:'codex',full:'saved'}))
  add('capture-b',3,'agent',tool('assistant_message','unused',{full:'saved'}),{binding:'capture-b'})
  const picked=querySourceSessions({projectId:'eng',kind:'agent',provider:'claude-code'}).items.find(item=>item.captureSessionId==='binding')!
  expect(executeEventQuery({parsed:request(`source:${picked.token}`).parsed}).items.map(event=>event.id)).toEqual(['claude'])
  expect(queryActivityPage(request(`provider:codex`)).items.map(item=>item.anchor.id)).toEqual(['codex'])
  expect(()=>executeEventQuery({parsed:request('source:bad-token').parsed})).toThrow(/source|Session/i)
})

it('keeps the page readable when one stored row has a non-object payload', () => {
  // #548: the projection computed a key by throwing, so a single malformed row
  // failed the whole query — permanently, because the chain is append-only and
  // the row cannot be removed. The row still appears; it just has no fields.
  add('good-a', 10, 'marker', { title: 'first' })
  getDB().prepare(`INSERT INTO events (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,source_ip,target_id,data,created_at,hash,prev_hash)
    VALUES ('bad-shape',20,'eng','binding','operator','shell','','host',NULL,NULL,'"str"',20,'fixture-hash',NULL)`).run()
  add('good-b', 30, 'marker', { title: 'third' })

  const page = queryActivityPage(request(''))
  expect(page.items).toHaveLength(3)
  expect(page.items.map((item) => item.anchor.id).sort()).toEqual(['bad-shape', 'good-a', 'good-b'])
  // The malformed row is not silently dropped from the count either.
  expect(page.totalGroups).toBe(3)
})

// Decision 2026-11-15 §2: a clean scope verdict is a source event of the
// activity it judged (attachedCauseId), not an activity of its own. It counts
// as a source and as a hit, but takes no part in the activity's time, anchor,
// pairing or class, and a hit on it alone does not list the activity.
describe('a clean scope verdict joins the activity it judged', () => {
  const seed = (fn: () => void): void => { getDB().transaction(fn)() }
  const verdict = (cause: string | null, distance = 'in_scope', more: Record<string, unknown> = {}) => ({
    subtype: 'scope_violation', target: '10.20.0.5', action: 'nmap -sV 10.20.0.5', source: 'shell', distance, authority: 'fact', severity: 'info',
    ...(cause ? { _causes: [cause] } : {}), ...more
  })
  const cmd = (subtype: string, more: Record<string, unknown> = {}) => ({ subtype, shell: 'zsh', terminalId: 't1', command_id: 'c1', command: 'nmap -sV 10.20.0.5', ...more })
  const http = (subtype: string) => ({ subtype, flow_id: 'f1', source: 'mitmproxy', method: 'GET', url: 'http://10.20.0.5/', host: '10.20.0.5' })
  const anchors = (req: ActivityRequest): string[] => queryActivityPage(req).items.map(a => a.anchor.id)
  const deleteLogged = (id: string): void => { getDB().prepare('DELETE FROM events_logged WHERE id=?').run(id) }

  it('a command and its verdict are one activity of three sources, anchored on the start', () => {
    seed(() => {
      add('s', 10, 'shell', cmd('command_start'))
      add('v', 11, 'system', verdict('s'))
      add('e', 20, 'shell', cmd('command_end', { exit_code: 0 }))
    })
    const page = queryActivityPage(request())
    expect(page.totalGroups).toBe(1)
    const a = page.items[0]
    expect([a.anchor.id, a.kind, a.state, a.action, a.sourceCount, a.matchedCount, a.firstAt, a.lastAt]).toEqual(['s', 'command', 'paired', 'command', 3, 3, 10, 20])
    expect(a.result).toEqual({ exitCode: 0 })
    expect(a.sourcePreview.ids).toEqual(['s', 'v', 'e'])
    const members = queryActivityMembers({ ...request(), ref: a, snapshot: page.snapshot })
    expect(members.items.map(m => m.event.id)).toEqual(['s', 'v', 'e'])
    expect(members.sourceCount).toBe(3)
  })

  it('a search for the command lists the activity once, with the verdict among its hits', () => {
    seed(() => {
      add('s', 10, 'shell', cmd('command_start'))
      add('v', 11, 'system', verdict('s'))
      add('e', 20, 'shell', cmd('command_end', { exit_code: 0 }))
    })
    const page = queryActivityPage(request('nmap'))
    expect(page.items.map(a => [a.anchor.id, a.sourceCount, a.matchedCount])).toEqual([['s', 3, 3]])
    expect([page.totalGroups, page.totalMatches]).toEqual([1, 3])
    expect(page.items[0].matchedPreview.ids).toEqual(['s', 'v', 'e'])
  })

  it('a hit on the verdict alone does not list the activity', () => {
    seed(() => {
      add('s', 10, 'shell', cmd('command_start', { command: 'id' }))
      add('v', 11, 'system', verdict('s', 'in_scope', { action: 'only-the-verdict-says-this' }))
    })
    expect(anchors(request('only-the-verdict-says-this'))).toEqual([])
    expect(anchors(request('', { filter: { agentType: 'system' } }))).toEqual([])
    expect(anchors(request('', { filter: { agentType: 'shell' } }))).toEqual(['s'])
  })

  it('an HTTP request (logged tier) keeps its chained verdict without being listed under "chain only" or source system', () => {
    seed(() => {
      add('req', 10, 'scanner', http('http_request_start'), { tier: 'logged' })
      add('v', 11, 'system', verdict('req', 'in_scope', { source: 'http' }))
      add('res', 20, 'scanner', http('http_response'), { tier: 'logged' })
    })
    const all = queryActivityPage(request())
    expect(all.items.map(a => [a.anchor.id, a.kind, a.sourceCount])).toEqual([['req', 'http', 3]])
    expect(queryActivityPage(request('', { filter: { tier: 'chained' } })).totalGroups).toBe(0)
    expect(queryActivityPage(request('', { filter: { agentType: 'system' } })).totalGroups).toBe(0)
  })

  it('a DNS query keeps its title and time when its verdict has the same or an earlier timestamp', () => {
    // Display order breaks a millisecond tie on rowid: q1 is the second logged
    // row and v1 the first chained one, so v1 sorts first if it may anchor.
    seed(() => {
      add('q2', 200, 'dns', { subtype: 'dns_query', query: 'b.example', qtype: 'A' }, { tier: 'logged' })
      add('q1', 100, 'dns', { subtype: 'dns_query', query: 'a.example', qtype: 'A' }, { tier: 'logged' })
      add('v1', 100, 'system', verdict('q1', 'in_scope', { source: 'dns', target: 'a.example', action: 'a.example' }))
      add('v2', 150, 'system', verdict('q2', 'in_scope', { source: 'dns', target: 'b.example', action: 'b.example' }))
    })
    const page = queryActivityPage(request())
    expect(page.items.map(a => [a.anchor.id, a.firstAt, a.lastAt, a.sourceCount, a.action])).toEqual([
      ['q2', 200, 200, 2, 'network'], ['q1', 100, 100, 2, 'network']
    ])
  })

  it('a verdict at any other distance, or citing a row that is not there, is still an activity of its own', () => {
    seed(() => {
      add('s', 10, 'shell', cmd('command_start'))
      add('excl', 11, 'system', verdict('s', 'excluded', { severity: 'critical' }))
      add('adj', 12, 'system', verdict('s', 'adjacent_subnet'))
      add('dangling', 13, 'system', verdict('gone'))
      add('causeless', 14, 'system', verdict(null))
      add('elsewhere', 15, 'system', verdict('s'), { project: 'other' })
    })
    expect(queryActivityPage(request()).items.map(a => [a.anchor.id, a.sourceCount, a.action])).toEqual([
      ['causeless', 1, 'system'], ['dangling', 1, 'system'], ['adj', 1, 'security'], ['excl', 1, 'security'], ['s', 1, 'command']
    ])
    expect(queryActivityPage({ ...request(), projectId: 'other' }).items.map(a => a.anchor.id)).toEqual(['elsewhere'])
  })

  it('a verdict that cites another clean verdict stays an activity of its own, whether that one joined or not', () => {
    // No writer produces this (a verdict is not scope-checked); the rule is
    // one level so the answer cannot depend on the order rows are projected.
    seed(() => {
      add('s', 10, 'shell', cmd('command_start'))
      add('v', 11, 'system', verdict('s'))
      add('d', 12, 'system', verdict('gone'))
      add('on-joined', 13, 'system', verdict('v'))
      add('on-alone', 14, 'system', verdict('d'))
    })
    expect(queryActivityPage(request()).items.map(a => [a.anchor.id, a.sourceCount])).toEqual([
      ['on-alone', 1], ['on-joined', 1], ['d', 1], ['s', 2]
    ])
  })

  it('takes the housekeeping flag of the row it judged, so the fast path and the selection path agree', () => {
    seed(() => {
      add('hook', 10, 'shell', cmd('command_start', { command: 'source ~/.redlog/shell-zsh-hook.zsh', command_id: 'h' }))
      add('vh', 11, 'system', verdict('hook'))
      add('s', 20, 'shell', cmd('command_start'))
      add('vs', 21, 'system', verdict('s'))
      // a second command whose start is the hook script and whose end is not
      add('hook2', 30, 'shell', cmd('command_start', { command: 'source ~/.redlog/shell-zsh-hook.zsh', command_id: 'h2' }))
      add('vh2', 31, 'system', verdict('hook2'))
      add('end2', 32, 'shell', cmd('command_end', { command: 'echo done', command_id: 'h2', exit_code: 0 }))
    })
    const visible = queryActivityPage(request('', { excludeHousekeeping: true }))
    expect(visible.items.map(a => [a.anchor.id, a.matchedCount])).toEqual([['hook2', 1], ['s', 2]])
    const selected = queryActivityPage(request('', { excludeHousekeeping: true, filter: { since: 0 } }))
    expect(selected.items.map(a => [a.anchor.id, a.matchedCount])).toEqual([['hook2', 1], ['s', 2]])
    expect(selected.items[0].matchedPreview.ids).toEqual(['end2'])
  })

  it('an activity filter judges the anchor, never the verdict', () => {
    seed(() => {
      add('s', 10, 'shell', cmd('command_start'))
      add('v', 11, 'system', verdict('s'))
    })
    expect(anchors(request('', { activityFilter: { actions: ['system'] } }))).toEqual([])
    expect(anchors(request('', { activityFilter: { actions: ['command'] } }))).toEqual(['s'])
  })

  it('after retention deletes the logged row it judged, the verdict is an activity of its own again', () => {
    seed(() => {
      add('q', 100, 'dns', { subtype: 'dns_query', query: 'a.example', qtype: 'A' }, { tier: 'logged' })
      add('v', 101, 'system', verdict('q', 'in_scope', { source: 'dns' }))
      add('q-keep', 200, 'dns', { subtype: 'dns_query', query: 'b.example', qtype: 'A' }, { tier: 'logged' })
    })
    expect(queryActivityPage(request()).items.map(a => [a.anchor.id, a.sourceCount])).toEqual([['q-keep', 1], ['q', 2]])
    deleteLogged('q')
    expect(queryActivityPage(request()).items.map(a => [a.anchor.id, a.sourceCount])).toEqual([['q-keep', 1], ['v', 1]])
  })

  it('a verdict that arrives after the page keeps the frozen page exact, and joins on refresh', () => {
    seed(() => {
      add('s', 10, 'shell', cmd('command_start'))
      add('m', 5, 'marker', { title: 'older' })
    })
    const first = queryActivityPage(request('', { limit: 1 }))
    seed(() => { add('v', 11, 'system', verdict('s')) })
    const frozen = queryActivityPage(request('', { limit: 1, snapshot: first.snapshot }))
    expect(frozen.items.map(a => [a.anchor.id, a.sourceCount])).toEqual([['s', 1]])
    expect(queryActivityPage(request('', { limit: 1, cursor: first.nextCursor })).items.map(a => a.anchor.id)).toEqual(['m'])
    expect(queryActivityPage(request()).items.map(a => [a.anchor.id, a.sourceCount])).toEqual([['s', 2], ['m', 1]])
  })
})

describe('Activity command result', () => {
  const cmd = (subtype: string, more: Record<string, unknown> = {}) => ({ subtype, shell: 'zsh', terminalId: 't1', command_id: 'c1', command: 'cat nope.txt', ...more })
  it('carries the paired command_end exit code on the summary', () => {
    add('s', 10, 'shell', cmd('command_start'))
    add('e', 20, 'shell', cmd('command_end', { exit_code: 1 }))
    const item = queryActivityPage(request()).items[0]
    expect(item.state).toBe('paired')
    expect(item.result).toEqual({ exitCode: 1 })
  })
  it('has no result while the command has no end', () => {
    add('s', 10, 'shell', cmd('command_start'))
    const item = queryActivityPage(request()).items[0]
    expect(item.state).toBe('call-only')
    expect(item.result).toBeUndefined()
  })
  it('reports a missing exit code as null, not as success', () => {
    add('s', 10, 'shell', cmd('command_start'))
    add('e', 20, 'shell', cmd('command_end'))
    expect(queryActivityPage(request()).items[0].result).toEqual({ exitCode: null })
  })
})
