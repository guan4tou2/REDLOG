// C3.2(b)1: the capture limits are settings. A body longer than the cap is cut
// and marked as cut, with its original size; a large binary body is not kept,
// and the event says so with its type, size and SHA-256. Neither is silent.
//
// The addon cases run the addon's own `request` hook under Python
// (test/helpers/addon-request-payload.ts), so they see the producer's shape.

import { beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { captureLimits, DEFAULT_MAX_BODY_BYTES, DEFAULT_SKIP_BINARY_MIN_BYTES, MAX_BODY_LIMIT_BYTES, MIN_BODY_LIMIT_BYTES } from '../src/core/capture-limits'
import { DEFAULT_CONFIG } from '../src/core/config'
import { captureLimitEnv } from '../src/main/services/managed-http-proxy'
import { bodySkipped, responseBodyState } from '../src/core/content-contract'
import { extractBodyToSidecar } from '../src/core/http-body-store'
import { runAddonGroups, type RequestGroup } from './helpers/addon-request-payload'

const MIB = 1024 * 1024
const http = (h: Record<string, unknown>) => ({ httpCapture: { ...DEFAULT_CONFIG.httpCapture, ...h } })

describe('captureLimits', () => {
  it('defaults to a 5 MiB body cap and a 1 MiB binary skip', () => {
    expect(DEFAULT_MAX_BODY_BYTES).toBe(5 * MIB)
    expect(captureLimits(DEFAULT_CONFIG)).toEqual({ maxBodyBytes: 5 * MIB, skipBinaryMinBytes: MIB })
    expect(captureLimits(null)).toEqual({ maxBodyBytes: 5 * MIB, skipBinaryMinBytes: DEFAULT_SKIP_BINARY_MIN_BYTES })
  })

  it('keeps a value in range and falls back to the default for one out of range', () => {
    expect(captureLimits(http({ maxBodyBytes: 2 * MIB })).maxBodyBytes).toBe(2 * MIB)
    for (const bad of [0, MIN_BODY_LIMIT_BYTES - 1, MAX_BODY_LIMIT_BYTES + 1, 1.5 * MIB + 0.5, '5', null, -1]) {
      expect(captureLimits(http({ maxBodyBytes: bad })).maxBodyBytes).toBe(DEFAULT_MAX_BODY_BYTES)
    }
    expect(captureLimits(http({ skipBinaryMinBytes: 0 })).skipBinaryMinBytes).toBe(0)
    expect(captureLimits(http({ skipBinaryMinBytes: 10 })).skipBinaryMinBytes).toBe(MIB)
  })

  it('a skip threshold above the cap is the cap', () => {
    expect(captureLimits(http({ maxBodyBytes: 512 * 1024, skipBinaryMinBytes: 4 * MIB }))).toEqual({ maxBodyBytes: 512 * 1024, skipBinaryMinBytes: 512 * 1024 })
  })

  it('the managed proxy gets them as the addon environment, the settings over an inherited REDLOG_MAX_BODY', () => {
    expect(captureLimitEnv({ maxBodyBytes: 2 * MIB, skipBinaryMinBytes: 0 })).toEqual({ REDLOG_MAX_BODY: String(2 * MIB), REDLOG_SKIP_BINARY_MIN: '0' })
    expect(captureLimitEnv(undefined)).toEqual({ REDLOG_MAX_BODY: String(5 * MIB), REDLOG_SKIP_BINARY_MIN: String(MIB) })
  })
})

describe('the addon under the limits', () => {
  const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
  const body = (data: Record<string, unknown>): Record<string, unknown> => data.request_body as Record<string, unknown>
  const limits = (max: number, skip?: string) => ({ REDLOG_MAX_BODY: String(max), REDLOG_SKIP_BINARY_MIN: skip ?? '' })
  const png = Buffer.alloc(MIB + 1, 7), small = Buffer.alloc(1000, 1), big = Buffer.alloc(MIB + 1, 0x41)
  const cut = Buffer.from('x'.repeat(300 * 1024)), overDefault = Buffer.from('y'.repeat(5 * MIB + 10))
  // Every case below in one Python start-up: each group loads the addon
  // under its own settings. The last group sets neither variable, so it gets
  // the addon's own defaults.
  const groups: RequestGroup[] = [
    { env: limits(5 * MIB, String(MIB)), cases: [{ contentType: 'image/png', body: png }] },
    { env: limits(5 * MIB, String(MIB)), cases: [
      { contentType: 'image/png', body: small },
      { contentType: 'image/svg+xml', body: big },
      { contentType: 'application/octet-stream', body: big },
      { contentType: 'video/mp4', body: big }
    ] },
    { env: limits(5 * MIB, '0'), cases: [{ contentType: 'video/mp4', body: big }] },
    { env: limits(128 * 1024), cases: [{ contentType: 'application/json', body: cut }] },
    { env: { REDLOG_MAX_BODY: '', REDLOG_SKIP_BINARY_MIN: '' }, cases: [{ contentType: 'text/plain', body: overDefault }] }
  ]
  let sent: Array<Array<Record<string, unknown>>> = []
  beforeAll(() => {
    const { python, groups: results } = runAddonGroups(groups)
    sent = results.map((g) => g.map((r) => { if (!('data' in r)) throw new Error(`addon (python ${python}): ${r.error}`); return r.data }))
  })

  it('skips a large image and says so: type, size and the whole body\'s SHA-256, no bytes', () => {
    const [data] = sent[0]
    expect(body(data)).toMatchObject({ data: '', skipped: 'binary-type', size: MIB + 1, sha256: sha(png), content_type: 'image/png', truncated: false })
    expect(bodySkipped(body(data))).toBe(true)
  })

  it('keeps a binary body below the threshold, a text body of any type, and every body at 0', () => {
    const [a, b, c, d] = sent[1]
    for (const data of [a, b, c]) expect(body(data).skipped).toBeUndefined()
    expect(body(d).skipped).toBe('binary-type')
    const [kept] = sent[2]
    expect(body(kept)).toMatchObject({ size: MIB + 1, truncated: false })
    expect(body(kept).skipped).toBeUndefined()
  })

  it('cuts a body past the cap and marks it: truncated, with its original size', () => {
    const [data] = sent[3]
    expect(body(data)).toMatchObject({ truncated: true, size: 300 * 1024, encoding: 'text' })
    expect((body(data).data as string).length).toBe(128 * 1024)
  })

  it('without the environment, the addon\'s own default cap is 5 MiB', () => {
    const [data] = sent[4]
    expect(body(data)).toMatchObject({ truncated: true, size: 5 * MIB + 10 })
    expect((body(data).data as string).length).toBe(5 * MIB)
  })
})

describe('a skipped body downstream', () => {
  const marker = { data: '', encoding: 'base64', size: 2 * MIB, sha256: 'ab'.repeat(32), truncated: false, skipped: 'binary-type', content_type: 'image/jpeg' }

  it('stays on the event as the marker: nothing is stored, nothing is dropped', () => {
    const data: Record<string, unknown> = { subtype: 'http_response', response_body: { ...marker } }
    extractBodyToSidecar(data, 'response_body')
    expect(data.response_body).toEqual(marker)
    expect(data.response_body_ref).toBeUndefined()
  })

  it('reads as skipped, not saved, in the transcript', () => {
    expect(responseBodyState({ response_body: marker, content_length: 2 * MIB })).toBe('skipped')
    expect(responseBodyState({ response_body: { ...marker, skipped: undefined, data: 'x' } })).toBe('saved')
  })
})
