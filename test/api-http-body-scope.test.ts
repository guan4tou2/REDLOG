import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { DEFAULT_CONFIG, saveConfig } from '../src/core/config'

// GET /api/http-body/<sha> goes through `deliver()` the way GET /api/export/har
// does (Spec 077 T016): a token holder cannot read the body of a row the delivery
// withholds by asking for its hash. A row is withheld when its target is out of
// scope, when it has no target or no scope places it (it is a question until the
// operator answers), or when the operator marked it 「不匯出」.
//
// Same shape as api-server.test.ts: its own HOME before the dynamic import,
// real HTTP against a live server over a temp project.
let initDB: typeof import('../src/core/db/index').initDB
let closeDB: typeof import('../src/core/db/index').closeDB
let api: typeof import('../src/core/api-server')
let ingest: typeof import('../src/core/ingest').ingest
let writeDeliveryMark: typeof import('../src/core/delivery/marks').writeDeliveryMark
let dbAvailable = false

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-bodyscope-home-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME

if (requires('better-sqlite3').ok) {
  initDB = (await import('../src/core/db/index')).initDB
  closeDB = (await import('../src/core/db/index')).closeDB
  api = await import('../src/core/api-server')
  ingest = (await import('../src/core/ingest')).ingest
  ;({ writeDeliveryMark } = await import('../src/core/delivery/marks'))
  dbAvailable = true
}

const listen = requires('listen')
const describeDB = dbAvailable ? listen.describe : describe.skip

const IN_SCOPE = 'in.scope-test.example'
const OUT_OF_SCOPE = 'out.other-test.example'

describeDB('GET /api/http-body/<sha> scope', () => {
  let tmpDir: string
  let base: string
  let headers: Record<string, string>
  function setScope(targets: string[], personalDomains: string[] = []): void {
    saveConfig(tmpDir, { ...DEFAULT_CONFIG, scope: { ...DEFAULT_CONFIG.scope, targets, personalDomains } })
  }
  let flow = 0

  /** Store one HTTP response with a body large enough to leave the event. */
  function storeBody(text: string, targetId: string | undefined, withPreview = true): string {
    const body = text.padEnd(5000, '.')
    const { event } = ingest({
      agentType: 'scanner',
      data: {
        subtype: 'http_response',
        flow_id: `flow-${++flow}`,
        response_body: { data: body, encoding: 'text', size: body.length, sha256: '' },
        ...(withPreview ? { response_preview: body.slice(0, 64) } : {})
      },
      engagementId: 'eng-1',
      operatorId: 'op-primary',
      ...(targetId ? { targetId } : {})
    })
    const ref = event?.data.response_body_ref as { sha256: string; file: string } | undefined
    if (!ref) throw new Error('the body did not reach the body store')
    return ref.sha256
  }

  /** One captured flow as a single response row, with a URL and a body large
   *  enough to leave the event. A flow of one row is what the mark is put on
   *  here: a mark on one row of a two-row flow is a separate question (what
   *  the HAR carries then is reported, not pinned). */
  function storeFlow(url: string, body: string, targetId: string | undefined = IN_SCOPE): { id: string; sha: string } {
    const text = body.padEnd(5000, '.')
    const { event } = ingest({
      agentType: 'scanner',
      data: {
        subtype: 'http_response',
        flow_id: `flow-${++flow}`,
        url,
        status: 200,
        content_type: 'text/plain',
        content_length: text.length,
        response_body: { data: text, encoding: 'text', size: text.length, sha256: '' },
        response_preview: text.slice(0, 64)
      },
      engagementId: 'eng-1',
      operatorId: 'op-primary',
      ...(targetId ? { targetId } : {})
    })
    const ref = event?.data.response_body_ref as { sha256: string } | undefined
    if (!event || !ref) throw new Error('the body did not reach the body store')
    return { id: event.id, sha: ref.sha256 }
  }

  /** The operator's 「不匯出」 toggle, as `delivery:setExcluded` writes it. */
  const setExcluded = (id: string, excluded: boolean): void => {
    writeDeliveryMark({ decision: excluded ? 'withhold' : 'clear', reason: 'operator-excluded', selector: { t: 'ids', ids: [id] } },
      { engagementId: 'eng-1', operatorId: 'op-primary' })
  }

  const get = (sha: string) => fetch(`${base}/api/http-body/${sha}`, { headers })
  const harText = async (): Promise<string> => {
    const res = await fetch(`${base}/api/export/har`, { headers })
    expect(res.status).toBe(200)
    return res.text()
  }

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-bodyscope-'))
    initDB(tmpDir)
    api.configureApi({
      engagementId: 'eng-1', operatorId: 'op-primary', operatorName: 'Primary'
    })
    const port = await api.startApiServer(0)
    api.onApiProjectOpen()
    base = `http://127.0.0.1:${port}`
    headers = { Authorization: `Bearer ${api.getApiToken()}` }
  })

  afterAll(async () => {
    api.stopApiServer()
    ;(await import('../src/core/http-body-index')).closeHttpBodyIndex()
    closeDB()
    fs.rmSync(tmpDir, { recursive: true, force: true })
    fs.rmSync(FAKE_HOME, { recursive: true, force: true })
  })

  it('serves a body that an in-scope event references', async () => {
    setScope([IN_SCOPE])
    const sha = storeBody('in-scope-only body', IN_SCOPE)
    const res = await get(sha)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: string }).data).toContain('in-scope-only body')
  })

  it('answers 404 for a body that only out-of-scope events reference', async () => {
    setScope([IN_SCOPE])
    const sha = storeBody('out-of-scope-only body', OUT_OF_SCOPE)
    const res = await get(sha)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'body not found' })
  })

  it('serves a body that both an in-scope and an out-of-scope event reference', async () => {
    setScope([IN_SCOPE])
    const sha = storeBody('shared body', OUT_OF_SCOPE)
    expect(storeBody('shared body', IN_SCOPE)).toBe(sha)
    expect((await get(sha)).status).toBe(200)
  })

  it('answers 404 for a body whose only event has no target once targets are configured', async () => {
    setScope([IN_SCOPE])
    const sha = storeBody('untargeted body', undefined)
    expect((await get(sha)).status).toBe(404)
  })

  // The export masks a body through its preview field's reference; an event
  // stored without one is not masked by it, so the route checks the target
  // itself.
  it('answers 404 for an out-of-scope or untargeted body that has no preview field', async () => {
    setScope([IN_SCOPE])
    expect((await get(storeBody('bare out-of-scope body', OUT_OF_SCOPE, false))).status).toBe(404)
    expect((await get(storeBody('bare untargeted body', undefined, false))).status).toBe(404)
    expect((await get(storeBody('bare in-scope body', IN_SCOPE, false))).status).toBe(200)
  })

  // Old contract: with no targets configured every body was served, as the HAR
  // export served every flow. Now a target nobody has declared a scope for is
  // asked about, not assumed (FR-112): the body waits for the operator's answer.
  it('answers 404 for a body no scope places, until the operator answers for its row', async () => {
    setScope([])
    const row = storeFlow(`https://${OUT_OF_SCOPE}/unplaced-flow`, 'unplaced body', OUT_OF_SCOPE)
    expect((await get(row.sha)).status).toBe(404)
    writeDeliveryMark({ decision: 'deliver', reason: 'answer', selector: { t: 'ids', ids: [row.id] } }, { engagementId: 'eng-1', operatorId: 'op-primary' })
    expect((await get(row.sha)).status).toBe(200)
  })

  // Old contract: a body only a personal-domain row referenced was 404 unless
  // the target was in scope too. `deliver` has no personal list: that row is
  // placed by the scope alone, so the personal list changes nothing here.
  it('places a body by the scope alone, whatever the personal list says', async () => {
    setScope([OUT_OF_SCOPE], [OUT_OF_SCOPE])
    expect((await get(storeBody('personal and in scope', OUT_OF_SCOPE))).status).toBe(200)
    setScope([IN_SCOPE], [OUT_OF_SCOPE])
    expect((await get(storeBody('personal and out of scope', OUT_OF_SCOPE))).status).toBe(404)
  })

  it('names the delivery in the answer that serves a body', async () => {
    setScope([IN_SCOPE])
    const res = await get(storeBody('delivery named body', IN_SCOPE))
    expect(res.status).toBe(200)
    const answer = await res.json() as { delivery: { basis: { includeOutOfScope: boolean }; result: { delivered: { chained: number; logged: number } } } }
    expect(answer.delivery.basis.includeOutOfScope).toBe(false)
    expect(answer.delivery.result.delivered.chained + answer.delivery.result.delivered.logged).toBeGreaterThan(0)
  })

  it('refuses out-of-scope and missing bodies with the same response', async () => {
    setScope([IN_SCOPE])
    const hidden = await get(storeBody('hidden body', OUT_OF_SCOPE))
    const missing = await get('0'.repeat(64))
    expect(hidden.status).toBe(404)
    expect(missing.status).toBe(404)
    expect(await hidden.text()).toBe(await missing.text())
  })

  it('follows the scope as it changes, with no cached answer', async () => {
    setScope([IN_SCOPE])
    const sha = storeBody('scope moves body', OUT_OF_SCOPE)
    expect((await get(sha)).status).toBe(404)
    setScope([OUT_OF_SCOPE])
    expect((await get(sha)).status).toBe(200)
  })

  it('leaves a marked flow out of the HAR export', async () => {
    setScope([IN_SCOPE])
    storeFlow(`https://${IN_SCOPE}/kept-har-flow`, 'kept-har-body-token')
    const marked = storeFlow(`https://${IN_SCOPE}/marked-har-url-token`, 'marked-har-body-token')
    setExcluded(marked.id, true)
    const har = await harText()
    expect(har).toContain('kept-har-flow')
    expect(har).toContain('kept-har-body-token')
    expect(har).not.toContain('marked-har-url-token')
    expect(har).not.toContain('marked-har-body-token')
  })

  it('answers 404 for the body of a marked row, as for a missing body', async () => {
    setScope([IN_SCOPE])
    const marked = storeFlow(`https://${IN_SCOPE}/marked-body-flow`, 'marked-body-token')
    setExcluded(marked.id, true)
    const hidden = await get(marked.sha)
    const missing = await get('0'.repeat(64))
    expect(hidden.status).toBe(404)
    expect(missing.status).toBe(404)
    expect(await hidden.text()).toBe(await missing.text())
  })

  it('serves a body that a marked row and an unmarked row both reference', async () => {
    setScope([IN_SCOPE])
    const marked = storeFlow(`https://${IN_SCOPE}/shared-marked-flow`, 'shared-marked-body')
    const kept = storeFlow(`https://${IN_SCOPE}/shared-kept-flow`, 'shared-marked-body')
    expect(kept.sha).toBe(marked.sha)
    setExcluded(marked.id, true)
    expect((await get(marked.sha)).status).toBe(200)
  })

  it('follows the mark as it changes, with no cached answer', async () => {
    setScope([IN_SCOPE])
    const row = storeFlow(`https://${IN_SCOPE}/mark-moves-flow`, 'mark-moves-body-token')
    setExcluded(row.id, true)
    expect((await get(row.sha)).status).toBe(404)
    expect(await harText()).not.toContain('mark-moves-flow')
    setExcluded(row.id, false)
    expect((await get(row.sha)).status).toBe(200)
    expect(await harText()).toContain('mark-moves-flow')
  })
})
