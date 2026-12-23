import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { initDB, closeDB } from '../src/core/db/index'
import { configureIngest, ingestEvent, _resetIngest } from '../src/core/ingest'
import { verifyChainFullAsync, type VerifyProgress } from '../src/core/chain-anchor'
import { getChainLength } from '../src/core/evidence-chain'
import { ensurePrimaryOperator, generateToken } from '../src/core/db/operators'

// t16j polish: a full walk says how far it has got, so the Evidence page
// shows "1,000 of 2,500 events walked" instead of a spinner.

let root: string
let homeSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-verify-progress-'))
  homeSpy = vi.spyOn(os, 'homedir').mockReturnValue(root)
  _resetIngest()
  initDB(path.join(root, 'p'))
  ensurePrimaryOperator('operator', 'Operator', generateToken())
  configureIngest({})
})
afterEach(() => { closeDB(); _resetIngest(); homeSpy.mockRestore(); fs.rmSync(root, { recursive: true, force: true }) })

describe('a full walk reports its progress', () => {
  it('starts at zero of the chained rows, rises per thousand, and ends intact', async () => {
    for (let i = 0; i < 2500; i++) ingestEvent('system', { subtype: 'note', text: `n${i}` }, { engagementId: 'p', operatorId: 'operator' })
    const total = getChainLength()
    expect(total).toBeGreaterThanOrEqual(2500)
    const seen: VerifyProgress[] = []
    const r = await verifyChainFullAsync((p) => seen.push(p))
    expect(r.ok).toBe(true)
    expect(seen[0]).toEqual({ walked: 0, total })
    expect(seen.every((p) => p.total === total)).toBe(true)
    const walked = seen.map((p) => p.walked)
    expect(walked).toEqual([...walked].sort((a, b) => a - b))
    expect(walked.filter((w) => w > 0).length).toBe(Math.floor(total / 1000))
  })

  it('costs nothing extra when nobody asks', async () => {
    ingestEvent('system', { subtype: 'note', text: 'one' }, { engagementId: 'p', operatorId: 'operator' })
    expect((await verifyChainFullAsync()).ok).toBe(true)
  })
})
