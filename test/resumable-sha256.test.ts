import { describe, it, expect } from 'vitest'
import * as crypto from 'crypto'
import { ResumableSha256 } from '../src/core/resumable-sha256'

const native = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex')

describe('ResumableSha256', () => {
  it('matches crypto on the FIPS vectors and on every length around a block', () => {
    expect(new ResumableSha256().digest('hex')).toBe(native(Buffer.alloc(0)))
    expect(new ResumableSha256().update(Buffer.from('abc')).digest('hex'))
      .toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    const data = crypto.randomBytes(300)
    for (let n = 0; n <= 300; n++) expect(new ResumableSha256().update(data.subarray(0, n)).digest('hex'), String(n)).toBe(native(data.subarray(0, n)))
  })

  it('gives the same digest however the bytes are split, saved and resumed', () => {
    const data = crypto.randomBytes(5000)
    for (let trial = 0; trial < 50; trial++) {
      let h = new ResumableSha256()
      let at = 0
      while (at < data.length) {
        const n = Math.min(data.length - at, crypto.randomInt(0, 200))
        h.update(data.subarray(at, at + n)); at += n
        expect(h.digest('hex')).toBe(native(data.subarray(0, at)))
        h = ResumableSha256.resume(JSON.parse(JSON.stringify(h.state())))!
      }
    }
  })

  it('refuses a state that does not add up', () => {
    const ok = new ResumableSha256().update(Buffer.from('hello')).state()
    expect(ResumableSha256.resume(ok)).not.toBeNull()
    for (const bad of [null, {}, 'x', { ...ok, bytes: 6 }, { ...ok, h: 'zz' }, { ...ok, bytes: -1 }, { ...ok, tail: '!!' }, { ...ok, bytes: 1.5 }]) {
      expect(ResumableSha256.resume(bad), JSON.stringify(bad)).toBeNull()
    }
  })
})
