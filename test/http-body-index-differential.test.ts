// Replay mixed writes, retention, searches and budgeted slices against a model.
// After each sync, check that refs below the watermark still point to the right
// source row, all covered bodies and latest prefixes have refs, and the mark
// counts every covered content row. Compare searches with the model and
// coverage with progress, then compare the drained index with a fresh build.
// REDLOG_DIFFERENTIAL_SEED=<n> replays one seed, <a>-<b> a range.
import { afterEach, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'
import { openFrozenReader } from './helpers/frozen-export-reader'

const sqlite = requires('better-sqlite3')
let db: typeof import('../src/core/db')
let idx: typeof import('../src/core/http-body-index')
if (sqlite.ok) {
  db = await import('../src/core/db')
  idx = await import('../src/core/http-body-index')
}

type Tier = 'events' | 'events_logged'
let dir = ''

/** mulberry32 */
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const sha = (s: string): string => createHash('sha256').update(s).digest('hex')
const indexFile = (): string => path.join(dir, 'http-body-index.db')

interface Body { id: string; tier: Tier; r: number; word: string; sha: string; pruned: boolean; deleted: boolean }
interface Transcript { id: string; tier: Tier; r: number; file: string; created: number; words: string[]; deleted: boolean }

async function run(seed: number): Promise<void> {
  const random = prng(seed), pick = <X>(xs: X[]): X => xs[Math.floor(random() * xs.length)]
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-body-differential-'))
  db.initDB(dir)
  fs.mkdirSync(path.join(dir, 'http-bodies'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'agent-transcripts'), { recursive: true })
  const source = db.getDB()
  const bodies: Body[] = [], trans: Transcript[] = [], text: Record<string, string> = { a: '', b: '' }
  let k = 0, clock = 1000, step = 0, op = ''
  const where = (): string => `seed ${seed} step ${step} (${op})`
  const insert = (id: string, tier: Tier, agentType: string, subtype: string, data: Record<string, unknown>, created: number): number =>
    Number(source.prepare(`INSERT INTO ${tier} (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,data,created_at${tier === 'events' ? ',hash' : ''})
      VALUES (?,1,'project','capture','operator',?,?,'host',?,?${tier === 'events' ? ",'hash'" : ''})`).run(id, agentType, subtype, JSON.stringify({ subtype, ...data }), created).lastInsertRowid)
  const addBody = (tier: Tier, link: boolean): void => {
    const n = k++, word = `w${String(n).padStart(5, '0')}x`, content = `body ${word} shared`
    const s = sha(content), ref = { sha256: s, file: `${s}.body`, size: Buffer.byteLength(content), encoding: 'text' }
    fs.writeFileSync(path.join(dir, 'http-bodies', ref.file), content)
    const id = `e${n}`, data = { url: 'http://h.test/', response_body_ref: ref }
    const r = insert(id, tier, 'scanner', 'http_response', data, clock++)
    if (link) idx.linkHttpBodyEvent({ id, data: { subtype: 'http_response', ...data }, engagementId: 'project', agentType: 'scanner' }, dir)
    bodies.push({ id, tier, r, word, sha: s, pruned: false, deleted: false })
  }
  const addTranscript = (tier: Tier): void => {
    const n = k++, f = pick(['a', 'b']), word = `t${String(n).padStart(5, '0')}x`
    text[f] += `{"line":"${word} talk"}\n`
    fs.writeFileSync(path.join(dir, 'agent-transcripts', `${f}.jsonl`), text[f])
    const id = `s${n}`, created = clock++
    const r = insert(id, tier, 'agent', 'transcript_snapshot', { snapshot_path: `agent-transcripts/${f}.jsonl`, cumulative_bytes: Buffer.byteLength(text[f]), cumulative_sha256: sha(text[f]) }, created)
    const prior = trans.filter(t => t.file === f).flatMap(t => t.words)
    trans.push({ id, tier, r, file: f, created, words: [...new Set([...prior, word])], deleted: false })
  }
  const latestOf = (f: string): Transcript | undefined => trans.filter(t => t.file === f && !t.deleted).sort((x, y) => y.created - x.created)[0]
  const oracle = (word: string): string[] => {
    const out = bodies.filter(b => b.word === word && !b.deleted && !b.pruned).map(b => b.id)
    for (const f of ['a', 'b']) {
      const latest = latestOf(f)
      if (latest?.words.includes(word)) out.push(latest.id)
    }
    return out.sort()
  }
  const anyWord = (): string => {
    const all = [...bodies.map(b => b.word), ...trans.flatMap(t => t.words)]
    return all.length ? pick(all) : 'zzzzzz'
  }
  const delLogged = (ids: number[]): void => {
    if (!ids.length) return
    source.prepare(`DELETE FROM events_logged WHERE rowid IN (${ids.map(() => '?').join(',')})`).run(...ids)
    for (const b of bodies) if (b.tier === 'events_logged' && !b.deleted && ids.includes(b.r)) b.deleted = true
    for (const t of trans) if (t.tier === 'events_logged' && !t.deleted && ids.includes(t.r)) t.deleted = true
  }
  const queue: Array<() => void> = []
  let now = 0
  let sliceError: unknown
  const start = (): void => {
    queue.length = 0
    idx.startHttpBodyIndexCatchUp(dir, {
      isCurrent: () => true, schedule: run => { queue.push(run) }, now: () => now++,
      sliceMs: 3, inlineMs: 1, onError: error => { sliceError = error }
    })
  }
  /** The watermark vouches only for what the index holds, and the index holds nothing wrong below it. */
  const checkMark = (): void => {
    if (!fs.existsSync(indexFile())) return
    const index = new Database(indexFile(), { readonly: true })
    try {
      const has = index.prepare("SELECT 1 FROM sqlite_master WHERE name='body_index_meta'").get()
      if (!has) return
      const row = index.prepare("SELECT value FROM body_index_meta WHERE key='mark'").get() as { value: string } | undefined
      if (!row) return
      const mark = JSON.parse(row.value) as { latest: string[]; tiers: Array<{ n: number; max: number; idAtMax: string | null }> }
      for (const [i, tier] of (['events', 'events_logged'] as const).entries()) {
        const max = mark.tiers[i].max
        const refs = index.prepare('SELECT event_id,row FROM body_event_refs WHERE tier=? AND row<=?').all(tier, max) as Array<{ event_id: string; row: number }>
        for (const ref of refs) {
          const at = source.prepare(`SELECT id FROM ${tier} WHERE rowid=?`).get(ref.row) as { id: string } | undefined
          expect(at?.id, `${where()}: ref ${ref.event_id} claims ${tier}:${ref.row} below the mark ${max}`).toBe(ref.event_id)
        }
        const held = new Set(refs.map(r => r.event_id))
        const coveredBodies = bodies.filter(b => b.tier === tier && !b.deleted && b.r <= max)
        const coveredTranscripts = trans.filter(s => s.tier === tier && !s.deleted && s.r <= max)
        for (const body of coveredBodies) {
          expect(held.has(body.id), `${where()}: body ${body.id}@${tier}:${body.r} is absent below the mark ${max}`).toBe(true)
        }
        for (const snapshot of coveredTranscripts.filter(s => mark.latest.includes(s.id))) {
          expect(held.has(snapshot.id), `${where()}: latest transcript ${snapshot.id}@${tier}:${snapshot.r} is absent below the mark ${max}`).toBe(true)
        }
        expect(mark.tiers[i].n, `${where()}: mark n for ${tier}`).toBe(coveredBodies.length + coveredTranscripts.length)
      }
    } finally { index.close() }
  }
  const state = (): unknown => {
    const index = new Database(indexFile(), { readonly: true })
    try {
      const refs = index.prepare('SELECT * FROM body_event_refs ORDER BY event_id,slot').all() as Array<Record<string, unknown>>
      const docs = (index.prepare('SELECT count(*) AS n FROM body_fts').get() as { n: number }).n
      const meta = index.prepare("SELECT key,value FROM body_index_meta WHERE key<>'directories' ORDER BY key").all()
      return { docs, meta, refs: refs.map(({ ref, verified_file, verified_sig, ...row }) => ({ ...row, vf: verified_file === null ? null : true, vs: verified_sig === null ? null : true })) }
    } finally { index.close() }
  }
  for (let i = 0; i < 12; i++) addBody(i % 3 ? 'events_logged' : 'events', false)
  addTranscript('events')
  addTranscript('events_logged')
  start()
  for (step = 0; step < STEPS; step++) {
    const r = random()
    if (step === Math.floor(STEPS / 2)) {
      op = 'frozen search'
      const word = bodies.find(b => !b.deleted && !b.pruned)?.word ?? anyWord()
      const expected = oracle(word)
      const reader = await openFrozenReader(dir, 'project')
      try {
        addBody('events_logged', true)
        const added = bodies.at(-1)!
        expect((await reader.search(word)).ids, where()).toEqual(expected)
        expect((await reader.search(added.word)).ids, where()).toEqual([])
      } finally { await reader.close() }
    } else if (r < 0.16) {
      op = 'body logged'
      addBody('events_logged', random() < 0.7)
    } else if (r < 0.22) {
      op = 'body chained'
      addBody('events', random() < 0.7)
    } else if (r < 0.32) {
      op = 'transcript'
      addTranscript(random() < 0.5 ? 'events' : 'events_logged')
    } else if (r < 0.60) {
      op = 'slice'
      if (queue.length) advance()
    } else if (r < 0.80) {
      op = 'search'
      const word = anyWord()
      const ids = search(word)
      const cov = idx.bodySearchCoverage()
      const want = oracle(word)
      for (const id of ids) expect(want, `${where()}: "${word}" returned ${id}, behind=${JSON.stringify(cov.behind)}`).toContain(id)
      expect(idx.httpBodyIndexProgress(dir).rows, `${where()}: progress and coverage`).toBe(cov.behind?.rows ?? 0)
      if (!cov.behind) {
        expect(ids, `${where()}: "${word}" with no behind`).toEqual(want)
      } else {
        expect(idx._extraEvents(dir), `${where()}: TEMP events while behind`).toBeLessThanOrEqual(2)
        const live = bodies.filter(b => !b.deleted).length + trans.filter(s => !s.deleted).length
        expect(cov.behind.total, `${where()}: behind.total`).toBe(live)
        expect(cov.behind.rows).toBeGreaterThan(0)
      }
    } else if (r < 0.84) {
      op = 'delete top logged'
      const top = (source.prepare('SELECT rowid AS r FROM events_logged ORDER BY rowid DESC LIMIT ?').all(1 + Math.floor(random() * 3)) as { r: number }[]).map(x => x.r)
      delLogged(top)
    } else if (r < 0.87) {
      op = 'delete old logged'
      const old = (source.prepare('SELECT rowid AS r FROM events_logged ORDER BY rowid LIMIT ?').all(1 + Math.floor(random() * 2)) as { r: number }[]).map(x => x.r)
      delLogged(old)
    } else if (r < 0.89) {
      op = 'delete middle logged'
      const rows = source.prepare('SELECT rowid AS r FROM events_logged ORDER BY rowid').all() as { r: number }[]
      if (rows.length >= 3) delLogged([rows[Math.floor(rows.length / 2)].r])
    } else if (r < 0.92) {
      op = 'prune'
      const live = bodies.filter(b => !b.pruned)
      if (live.length) {
        const body = pick(live)
        fs.rmSync(path.join(dir, 'http-bodies', `${body.sha}.body`))
        body.pruned = true
        idx.pruneHttpBodyIndex(body.sha, dir)
      }
    } else if (r < 0.96) {
      op = 'reopen'
      idx.closeHttpBodyIndex()
      start()
    } else {
      op = 'wake twice'
      idx.startHttpBodyIndexCatchUp(dir, { isCurrent: () => true })
    }
    expect(queue.length, `${where()}: one chain`).toBeLessThanOrEqual(1)
  }

  function advance(): void {
    queue.shift()!()
    checkAfterSync()
  }

  function search(word: string): string[] {
    const ids = idx.searchHttpBodyTermIds(word, dir).flatMap(group => group.eventIds).sort()
    checkAfterSync()
    return ids
  }

  function checkAfterSync(): void {
    expect(sliceError, where()).toBeUndefined()
    checkMark()
  }

  op = 'drain'
  const drain = (): void => {
    for (let i = 0; queue.length && i <= bodies.length + trans.length; i++) advance()
    expect(queue, where()).toHaveLength(0)
  }
  drain()
  search('shared')   // recheck
  drain()
  search('shared')
  drain()
  expect(idx.bodySearchCoverage().behind, `${where()}: behind after drain`).toBeUndefined()
  expect(idx.httpBodyIndexProgress(dir).rows).toBe(0)
  for (const b of bodies) expect(search(b.word), `${where()}: final ${b.word}`).toEqual(oracle(b.word))
  for (const w of new Set(trans.flatMap(s => s.words))) expect(search(w), `${where()}: final ${w}`).toEqual(oracle(w))
  const sliced = state()
  idx.closeHttpBodyIndex()
  for (const f of ['', '-wal', '-shm']) fs.rmSync(indexFile() + f, { force: true })
  search('shared')
  search('shared')
  expect(sliced, `seed ${seed}: sliced state equals a fresh unbudgeted build`).toEqual(state())
}

const STEPS = 300
function seeds(spec = process.env.REDLOG_DIFFERENTIAL_SEED): number[] {
  if (!spec) return [1, 2, 3, 4, 5]
  const [from, to = from] = spec.split('-').map(Number)
  return Array.from({ length: to - from + 1 }, (_, i) => from + i)
}

sqlite.describe('body index differential', () => {
  afterEach(() => {
    idx.closeHttpBodyIndex()
    db.closeDB()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  it.each(seeds())('seed %i', run)
})
