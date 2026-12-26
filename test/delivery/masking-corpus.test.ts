// The golden masking corpus (test/delivery/helpers/masking-corpus.ts) through
// the delivery engine and the Settings test box: each case leaves as exactly
// the recorded text, and each negative case leaves unchanged.
//
// The engine's rules one by one are in redact.test.ts. This file holds
// realistic tool text end to end, so a change to any rule that alters what a
// real credential line turns into shows up here as a changed golden line.
// The same corpus goes through export, the export preview and the API in
// masking-corpus-surfaces.test.ts.

import { describe, expect, it } from 'vitest'
import { deliveryRedactionPolicy, redactForDelivery } from '../../src/core/delivery/redact'
import { testMaskWords } from '../../src/core/mask-words'
import { MASK_WORDS, MUST_MASK, MUST_STAY, SHORT_ENCODED_SECRETS, leakedSecrets, secretForms, withoutEncodedFields } from './helpers/masking-corpus'

const policy = deliveryRedactionPolicy({ denylist: [...MASK_WORDS], lootValues: [] })
const masked = (text: string): unknown =>
  redactForDelivery({ agentType: 'shell', data: { subtype: 'command_end', stdout: text } }, policy).data.stdout

describe('the golden masking corpus: what must be masked', () => {
  it('has distinct ids and at least one secret per case', () => {
    const ids = [...MUST_MASK, ...MUST_STAY].map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const c of MUST_MASK) {
      expect(c.secrets.length, c.id).toBeGreaterThan(0)
      for (const s of c.secrets) expect(c.input, c.id).toContain(s)
    }
  })

  it('keeps a secret of base64 or hex characters at 12 characters or more, but for the listed short ones', () => {
    const short = MUST_MASK.flatMap((c) => c.secrets.filter((x) => /^[A-Za-z0-9+/=_-]+$/.test(x) && x.length < 12).map((x) => `${c.id}: ${x}`))
    expect(short).toEqual(Object.entries(SHORT_ENCODED_SECRETS).map(([id, x]) => `${id}: ${x}`))
  })

  for (const c of MUST_MASK) {
    it(`${c.id}: leaves as the golden text, with no secret left`, () => {
      const out = masked(c.input)
      expect(out).toBe(c.expected)
      for (const s of c.secrets) for (const form of secretForms(s)) expect(out, `${c.id} keeps ${JSON.stringify(form)}`).not.toContain(form)
    })
  }

  it('the Settings test box shows the export text the engine writes', () => {
    for (const c of MUST_MASK) {
      const r = testMaskWords(c.input, [...MASK_WORDS])
      expect(r.delivery, c.id).toBe(c.expected)
    }
  })
})

describe('the golden masking corpus: what must stay as it is', () => {
  for (const c of MUST_STAY) {
    it(`${c.id}: unchanged`, () => {
      const out = redactForDelivery({ agentType: 'shell', data: { subtype: 'command_end', stdout: c.input } }, policy)
      expect(out.data.stdout).toBe(c.input)
      expect(out.replacements).toEqual([])
    })
  }

  it('the Settings test box changes none of them', () => {
    for (const c of MUST_STAY) {
      const r = testMaskWords(c.input, [...MASK_WORDS])
      expect(r.delivery, c.id).toBe(c.input)
      expect(r.deliveryRules, c.id).toEqual([])
    }
  })
})

// A short secret inside a random signature is not a leak (the masking corpus
// files and surfaces tests search with leakedSecrets). The seeded signature
// carries `gzip` where a real one did, about once in 700 runs.
describe('the secret search reads past the encoded fields', () => {
  // A real row signature and a real manifest key, with `gzip` in place of
  // four of their characters: the lengths stay 88 and 44.
  const sig = 'MQjWhCqavfxGvCEk7gwGLfSn33hpqmZqVc9d5gzipE1RXNI0e6zgwmU20vLUPE+s0nBCY2yKQF+cDShH6ZFiAQ=='
  const key = 'I1HXQevr9dOpvgdb/aQN9arDJA63S4j5cqrHgzipuDE='
  const row = (field: string, value: string) => JSON.stringify({ id: 'e1', [field]: value, data: { stdout: 'ok' } }, null, 2)

  it('does not find gzip in a seeded signature, raw or JSON-escaped once or twice', () => {
    const once = JSON.stringify(row('signature', sig))
    expect([sig.length, key.length]).toEqual([88, 44])
    for (const text of [row('signature', sig), once, JSON.stringify(once), row('signerPubKey', key), row('endorsement', sig)]) {
      expect(text, 'the seed is there to be found').toContain('gzip')
      expect(leakedSecrets(text)).toEqual([])
    }
  })

  it('still finds gzip anywhere else, next to a signature too', () => {
    expect(leakedSecrets(row('stdout', `etag:${sig}`))).toEqual(['pot-etag-key-word: "gzip"'])
    expect(leakedSecrets(`${row('signature', sig)}\n{"stdout":"x:gzip"}`)).toEqual(['pot-etag-key-word: "gzip"'])
    // A value that is not base64 is not emptied, even in a signature field.
    expect(withoutEncodedFields('{"signature": "gzip secret here"}')).toContain('gzip')
    // Only the exact names, with base64 of the expected length.
    for (const text of [
      row('signature note', sig), row('signatures', sig), row('Signature', sig), row('note', sig),
      row('signature', `${sig}A`), row('signature', sig.slice(4)), row('signerPubKey', sig), row('publicKey', `${key}AAAA`)
    ]) expect(leakedSecrets(text), text).toEqual(['pot-etag-key-word: "gzip"'])
  })
})
