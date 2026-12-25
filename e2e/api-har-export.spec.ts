import { test, expect, _electron as electron } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MAIN_ENTRY, REPO_ROOT, makeTempHome, openTestProject, answerPendingViaBridge } from './helpers'

// #19: the app writes the HAR `GET /api/export/har` answers with in its export
// worker (har-export-stream.ts writeApiHar). Against the built app: the HAR
// carries the recorded exchange, masks the credential it was sent with, and
// leaves one seal row behind.
test('GET /api/export/har answers from the export worker in the running app', async () => {
  test.setTimeout(120_000)
  const tmpHome = makeTempHome('redlog-api-har-')
  const app = await electron.launch({
    args: [MAIN_ENTRY], cwd: REPO_ROOT,
    env: { ...process.env, NODE_ENV: 'test', HOME: tmpHome, USERPROFILE: tmpHome, REDLOG_E2E: '1' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await openTestProject(page, 'api-har')
    const port = readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf-8').trim()
    const token = readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf-8').trim()
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` }
    const secret = `sv-e2e-har-${Date.now()}`
    for (const data of [
      { subtype: 'http_request_start', flow_id: 'e2e-flow', method: 'GET', url: 'http://har.example.test/login', host: 'har.example.test', request_headers: [['Authorization', `Bearer ${secret}`]] },
      { subtype: 'http_response', flow_id: 'e2e-flow', status: 200, response_body: { data: 'hello from the flow', encoding: 'text' } }
    ]) {
      const posted = await fetch(`http://127.0.0.1:${port}/api/events`, { method: 'POST', headers, body: JSON.stringify({ agent_type: 'scanner', data }) })
      expect(posted.status).toBeLessThan(300)
    }
    // The API delivers only what the operator has answered for (Spec 077 FR-112).
    await answerPendingViaBridge(page, { format: 'har' })
    const res = await fetch(`http://127.0.0.1:${port}/api/export/har`, { headers: { authorization: `Bearer ${token}` } })
    const text = await res.text()
    expect(res.status, text.slice(0, 300)).toBe(200)
    const entries = JSON.parse(text).log.entries as Array<{ request: { url: string }; response: { content: { text?: string } } }>
    expect(entries.map(e => e.request.url)).toEqual(['http://har.example.test/login'])
    expect(entries[0].response.content.text).toBe('hello from the flow')
    expect(text).not.toContain(secret)
    const seals = await fetch(`http://127.0.0.1:${port}/api/events?agent_type=system&limit=1000`, { headers: { authorization: `Bearer ${token}` } })
      .then(r => r.json()) as { events: Array<{ data?: { subtype?: string; delivery?: { destination?: string; format?: string } } }> }
    expect(seals.events.filter(e => e.data?.subtype === 'export_sealed' && e.data.delivery?.format === 'har' && e.data.delivery.destination === 'api')).toHaveLength(1)
  } catch (e) {
    console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw e
  } finally {
    await app.close()
  }
})
