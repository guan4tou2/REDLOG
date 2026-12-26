// Security review of 655eecd9 (Low 5): when retention cannot read which
// automatic screenshots were picked, it does not sweep the screenshot store
// at all. Treating nothing as picked would evict picked frames first.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'fs'
import path from 'path'
import os from 'os'

vi.mock('../src/core/delivery/marks', async (orig) => ({
  ...(await orig<typeof import('../src/core/delivery/marks')>()),
  readDeliveryMarks: () => { throw new Error('the marks could not be read') }
}))

const sqlite = requires('better-sqlite3')
const OPTS = { engagementId: 'eng', operatorId: 'op' }

sqlite.describe('retention when the picked frames cannot be read', () => {
  let dir: string
  let db: typeof import('../src/core/db/index')
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-picked-unreadable-'))
    db = await import('../src/core/db/index')
    db.initDB(dir)
  })
  afterEach(() => { db.closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })

  it('skips the screenshot sweep instead of evicting as if nothing were picked', async () => {
    const { insertEvent } = await import('../src/core/db/events')
    const { sweepArtifactStore } = await import('../src/core/retention')
    const shots = path.join(dir, 'screenshots')
    fs.mkdirSync(shots, { recursive: true })
    for (let k = 0; k < 6; k++) {
      const name = `2026-12-25T10-0${k}-00-000Z_periodic.jpg`
      fs.writeFileSync(path.join(shots, name), Buffer.alloc(1000, 1))
      insertEvent('screenshot', { trigger: 'periodic', filePath: path.join(shots, name), filename: name, sha256: 's'.repeat(64) }, OPTS)
    }
    const r = sweepArtifactStore('screenshot', { retention: { screenshots: { maxBytes: 3000 } } }, OPTS)
    expect(r.evicted).toBe(0)
    expect(fs.readdirSync(shots)).toHaveLength(6)
  })
})
