// SHA-256 (FIPS 180-4) whose running state can be saved and resumed.
//
// Node's `crypto.Hash` cannot export its state, so a digest over a file that
// keeps growing had to be rebuilt by reading the whole file again after every
// restart. The AI transcript sidecar is that file: its `transcript_snapshot`
// carries the SHA-256 of its first N bytes (docs/audit-trail.md), and the
// tailer reread hundreds of MiB to seed it each time a project opened. With
// this the checkpoint carries the state and a reopen reads nothing.
//
// The digest is plain SHA-256 and equals `crypto.createHash('sha256')` over
// the same bytes (test/resumable-sha256.test.ts).

const K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])
const INIT = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]

/** What a checkpoint stores: the eight state words, the bytes not yet in a
 *  block, and how many bytes have been hashed in all. */
export interface Sha256State { h: string; tail: string; bytes: number }

export class ResumableSha256 {
  private readonly h = new Int32Array(INIT)
  private readonly w = new Int32Array(64)
  private readonly block = Buffer.alloc(64)
  private used = 0
  private total = 0

  static resume(state: unknown): ResumableSha256 | null {
    if (!state || typeof state !== 'object') return null
    const { h, tail, bytes } = state as Partial<Sha256State>
    if (typeof h !== 'string' || !/^[0-9a-f]{64}$/.test(h) || typeof tail !== 'string' || !Number.isSafeInteger(bytes) || (bytes as number) < 0) return null
    const rest = Buffer.from(tail, 'base64')
    if (rest.length !== (bytes as number) % 64 || rest.toString('base64') !== tail) return null
    const out = new ResumableSha256()
    for (let i = 0; i < 8; i++) out.h[i] = parseInt(h.slice(i * 8, i * 8 + 8), 16)
    rest.copy(out.block)
    out.used = rest.length
    out.total = bytes as number
    return out
  }

  get bytes(): number { return this.total }

  state(): Sha256State {
    let h = ''
    for (let i = 0; i < 8; i++) h += (this.h[i] >>> 0).toString(16).padStart(8, '0')
    return { h, tail: this.block.subarray(0, this.used).toString('base64'), bytes: this.total }
  }

  update(data: Uint8Array): this {
    let i = 0
    this.total += data.length
    if (this.used) {
      const take = Math.min(64 - this.used, data.length)
      this.block.set(data.subarray(0, take), this.used)
      this.used += take; i = take
      if (this.used < 64) return this
      this.compress(this.block, 0)
      this.used = 0
    }
    for (; i + 64 <= data.length; i += 64) this.compress(data, i)
    if (i < data.length) { this.block.set(data.subarray(i), 0); this.used = data.length - i }
    return this
  }

  copy(): ResumableSha256 {
    const out = new ResumableSha256()
    out.h.set(this.h)
    this.block.copy(out.block)
    out.used = this.used
    out.total = this.total
    return out
  }

  /** Finishes a copy, so this hash can keep taking bytes. */
  digest(encoding: 'hex'): string {
    const c = this.copy()
    const bits = this.total * 8
    const pad = Buffer.alloc((this.used < 56 ? 56 : 120) - this.used + 8)
    pad[0] = 0x80
    // 64-bit big-endian length; `total` is a safe integer, so bits < 2^56.
    pad.writeUInt32BE(Math.floor(bits / 0x100000000), pad.length - 8)
    pad.writeUInt32BE(bits >>> 0, pad.length - 4)
    c.update(pad)
    let out = ''
    for (let i = 0; i < 8; i++) out += (c.h[i] >>> 0).toString(16).padStart(8, '0')
    void encoding
    return out
  }

  private compress(data: Uint8Array, at: number): void {
    const w = this.w
    for (let t = 0; t < 16; t++) {
      const j = at + t * 4
      w[t] = (data[j] << 24) | (data[j + 1] << 16) | (data[j + 2] << 8) | data[j + 3]
    }
    for (let t = 16; t < 64; t++) {
      const a = w[t - 15], b = w[t - 2]
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3)
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10)
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0
    }
    const h = this.h
    let a = h[0] | 0, b = h[1] | 0, c = h[2] | 0, d = h[3] | 0, e = h[4] | 0, f = h[5] | 0, g = h[6] | 0, k = h[7] | 0
    for (let t = 0; t < 64; t++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const t1 = (k + S1 + ((e & f) ^ (~e & g)) + K[t] + w[t]) | 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0
      k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0
    }
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0; h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + k) | 0
  }
}
