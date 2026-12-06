// Spec 077 T050/T051, slice R1 — the delivery masking engine, fixed cases.
//
// Canaries hold a digit and a hyphen, so none can be part of `[REDACTED:…]`.
// Every case checks the returned `data` and `replacements`/`hits` together.

import { createHash } from 'crypto'
import { describe, expect, it } from 'vitest'
import {
  deliveryRedactionPolicy,
  NEVER_REWRITTEN,
  redactForDelivery,
  type DeliveryRedactionInput,
  type RedactionOutcome
} from '../../src/core/delivery/redact'
import { RESERVED_DATA_KEYS } from '../../src/core/ingest/stamp'
import { boundDataDepth } from '../../src/core/ingest/depth'
import { EXAMPLES } from '../kinds/examples'

const C1 = 'cnry1-alpha-0001'
const C2 = 'cnry2-bravo-0002'
const C3 = 'cnry3-delta-0003'
const HV = 'cnry4-hdrval-0004'

const policyOf = (denylist: string[] = [C1], lootValues: string[] = []) => deliveryRedactionPolicy({ denylist, lootValues })
const run = (agentType: string, data: Record<string, unknown>, input?: Partial<DeliveryRedactionInput>) =>
  redactForDelivery({ agentType, data }, deliveryRedactionPolicy({ denylist: [C1], lootValues: [], ...input }))

/** RFC 6901: split on `/`, unescape `~1` then `~0`. */
function resolve(data: unknown, pointer: string): unknown {
  if (pointer === '') return data
  let cur: unknown = data
  for (const raw of pointer.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~')
    if (cur === null || typeof cur !== 'object') throw new Error(`pointer ${pointer} leaves the tree at ${key}`)
    cur = (cur as Record<string, unknown>)[key]
  }
  return cur
}

/** Every replacement resolves to a string in the returned data with the right hash. */
function checkReplacements(out: RedactionOutcome): void {
  for (const r of out.replacements) {
    const leaf = resolve(out.data, r.field)
    expect(typeof leaf, r.field).toBe('string')
    expect(createHash('sha256').update(leaf as string, 'utf8').digest('hex'), r.field).toBe(r.sha256)
  }
}

const fields = (out: RedactionOutcome) => out.replacements.map((r) => r.field)

describe('redactForDelivery: where a value is found', () => {
  it('(a) a mark made from a bookmark: nested context text', () => {
    const data = { title: 't', bookmark: { context: { lastCommand: `curl ${C1}`, cwd: '/work' } } }
    const out = run('marker', data)
    expect(resolve(out.data, '/bookmark/context/lastCommand')).toBe('curl [REDACTED:denylist]')
    expect(fields(out)).toEqual(['/bookmark/context/lastCommand'])
    expect(out.hits).toEqual([{ field: '/bookmark/context/lastCommand', rule: 'denylist', count: 1 }])
    expect((out.data.bookmark as { context: { cwd: string } }).context.cwd).toBe('/work')
    checkReplacements(out)
  })

  it('(b) agent:tool_call: tool_input.command', () => {
    const out = run('agent', { subtype: 'tool_call', tool_name: 'Bash', tool_input: { command: `ls ${C1}` } })
    expect(fields(out)).toEqual(['/tool_input/command'])
    expect(resolve(out.data, '/tool_input/command')).toBe('ls [REDACTED:denylist]')
    expect(out.data.subtype).toBe('tool_call')
    checkReplacements(out)
  })

  it('(d) an array element: dns_response answers[0].data', () => {
    const out = run('dns', { subtype: 'dns_response', answers: [{ type: 'A', data: C1 }] })
    expect(fields(out)).toEqual(['/answers/0/data'])
    expect(resolve(out.data, '/answers/0/data')).toBe('[REDACTED:denylist]')
    checkReplacements(out)
  })

  it('(I1) a value at offset 5000 of an 8 KiB stdout', () => {
    const stdout = 'x'.repeat(5000) + C1 + 'y'.repeat(8192 - 5000 - C1.length)
    const out = run('shell', { subtype: 'command_end', stdout })
    expect(fields(out)).toEqual(['/stdout'])
    const text = out.data.stdout as string
    expect(text).toBe('x'.repeat(5000) + '[REDACTED:denylist]' + 'y'.repeat(8192 - 5000 - C1.length))
    checkReplacements(out)
  })

  it('(I2) a marker row with the value in notes and no redactions', () => {
    const out = run('marker', { title: 'Found', notes: `see ${C1}` })
    expect(out.data.notes).toBe('see [REDACTED:denylist]')
    expect(fields(out)).toEqual(['/notes'])
  })

  it('(I5) a loot value in /matches/0/preview of a loot row', () => {
    const out = run('loot', { subtype: 'credential_detected', matches: [{ preview: `v=${C2}` }] }, { lootValues: [C2] })
    expect(resolve(out.data, '/matches/0/preview')).toBe('v=[REDACTED:loot]')
    expect(out.hits).toEqual([{ field: '/matches/0/preview', rule: 'loot', count: 1 }])
    checkReplacements(out)
  })

  it('(I9) a row written with no spans, a denylist entry added later', () => {
    const data = { command: `echo ${C3}` }
    expect(run('shell', data, { denylist: [] }).data).toBe(data)
    const out = run('shell', data, { denylist: [C3] })
    expect(out.data.command).toBe('echo [REDACTED:denylist]')
  })

  it('(I12) the same loot value in a loot row and in a command row', () => {
    const input = { denylist: [], lootValues: [C2] }
    const loot = run('loot', { subtype: 'credential_detected', value: C2 }, input)
    const cmd = run('shell', { subtype: 'command_start', command: `login ${C2}` }, input)
    expect(loot.data.value).toBe('[REDACTED:loot]')
    expect(cmd.data.command).toBe('login [REDACTED:loot]')
  })
})

describe('redactForDelivery: header-name rule', () => {
  it('(c) object shape: value at Authorization, whole leaf', () => {
    const out = run('scanner', { request_headers: { Authorization: HV, Accept: 'text/html' } })
    expect(out.data.request_headers).toEqual({ Authorization: '[REDACTED:header]', Accept: 'text/html' })
    expect(out.hits).toEqual([{ field: '/request_headers/Authorization', rule: 'header', count: 1 }])
    checkReplacements(out)
  })

  it('(c) pair shape: the name element stays, the value is replaced', () => {
    const out = run('scanner', { request_headers: [['Authorization', HV], ['Accept', 'text/html']] })
    expect(out.data.request_headers).toEqual([['Authorization', '[REDACTED:header]'], ['Accept', 'text/html']])
    expect(fields(out)).toEqual(['/request_headers/0/1'])
    checkReplacements(out)
  })

  it('(c) Cookie and Set-Cookie give the cookie rule, arrays give every element the name', () => {
    const out = run('scanner', {
      h: { Cookie: HV, 'Set-Cookie': [`${HV}-a`, `${HV}-b`] },
      pairs: [['cookie', HV], ['SET-COOKIE', HV]]
    })
    expect(out.data).toEqual({
      h: { Cookie: '[REDACTED:cookie]', 'Set-Cookie': ['[REDACTED:cookie]', '[REDACTED:cookie]'] },
      pairs: [['cookie', '[REDACTED:cookie]'], ['SET-COOKIE', '[REDACTED:cookie]']]
    })
    expect(out.hits.every((h) => h.rule === 'cookie' && h.count === 1)).toBe(true)
    expect(out.replacements).toHaveLength(5)
    checkReplacements(out)
  })

  it('(c) X-Api-Key and x-auth-token give header; look-alike names do not', () => {
    const out = run('scanner', {
      h: { 'X-Api-Key': HV, 'x-auth-token': HV, 'x-request-id': 'r-1', 'api-key': 'k-1', 'content-type': 'text/plain', 'x-key': 'k-2' }
    })
    expect(out.data.h).toEqual({
      'X-Api-Key': '[REDACTED:header]', 'x-auth-token': '[REDACTED:header]',
      'x-request-id': 'r-1', 'api-key': 'k-1', 'content-type': 'text/plain', 'x-key': 'k-2'
    })
    expect(out.hits.map((h) => h.rule)).toEqual(['header', 'header'])
  })

  it('(c) names are case-insensitive, and a header three levels down is caught', () => {
    const out = run('scanner', { a: { b: { c: { AUTHORIZATION: HV, 'Proxy-Authorization': HV, 'X-CSRF-TOKEN': HV } } } })
    expect(out.data).toEqual({ a: { b: { c: { AUTHORIZATION: '[REDACTED:header]', 'Proxy-Authorization': '[REDACTED:header]', 'X-CSRF-TOKEN': '[REDACTED:header]' } } } })
    expect(fields(out)).toEqual(['/a/b/c/AUTHORIZATION', '/a/b/c/Proxy-Authorization', '/a/b/c/X-CSRF-TOKEN'])
    checkReplacements(out)
  })

  it('a leaf already equal to the replacement is left alone; the literal rules skip a header leaf', () => {
    const data = { h: { Authorization: '[REDACTED:header]' } }
    const out = run('scanner', data)
    expect(out.data).toBe(data)
    expect(out.hits).toEqual([])
    const both = run('scanner', { h: { Authorization: C1 } })
    expect(both.hits).toEqual([{ field: '/h/Authorization', rule: 'header', count: 1 }])
  })
})

describe('redactForDelivery: the never-rewritten table', () => {
  it('(e) planted in the table stays as planted, and the result is "no replacement"', () => {
    const data = {
      subtype: C1,
      markerId: C1,
      _causes: [C1],
      _ingest: { note: C1 },
      _raw: { sha: C1 },
      response_body_ref: { sha256: C1, file: C1, encoding: C1, size: 4 },
      redactions: [{ field: 'x', hint: C1 }]
    }
    const out = run('scanner', data)
    expect(out.data).toBe(data)
    expect(out.replacements).toEqual([])
    expect(out.hits).toEqual([])
    const mark = { subtype: 'delivery_mark', selector: { ids: [C1] } }
    const markOut = run('system', mark)
    expect(markOut.data).toBe(mark)
    for (const k of ['_clock_anomaly', '_source_time_rejected']) {
      const d = { [k]: { v: C1 } }
      expect(run('scanner', d).data).toBe(d)
    }
  })

  it('(e) the same names one level down are ordinary content', () => {
    const out = run('agent', {
      tool_input: { subtype: C1 },
      x: { _causes: [C1], _raw: C1, markerId: C1, response_body_ref: { sha256: C1 } }
    })
    expect(fields(out).sort()).toEqual([
      '/tool_input/subtype', '/x/_causes/0', '/x/_raw', '/x/markerId', '/x/response_body_ref/sha256'
    ].sort())
    checkReplacements(out)
  })

  it('(e) a selector on a row that is not a delivery mark, and other _ref members, are replaced', () => {
    const out = run('system', { subtype: 'scope_violation', selector: { ids: [C1] }, response_body_ref: { note: C1, file: 'f' } })
    expect(fields(out).sort()).toEqual(['/response_body_ref/note', '/selector/ids/0'])
    const other = run('scanner', { subtype: 'delivery_mark', selector: { ids: [C1] } })
    expect(fields(other)).toEqual(['/selector/ids/0'])
  })

  it('(e) a non-string subtype or ref member does not hide a value', () => {
    const out = run('scanner', { subtype: { v: C1 }, markerId: [C1], response_body_ref: { sha256: { v: C1 } } })
    expect(fields(out).sort()).toEqual(['/markerId/0', '/response_body_ref/sha256/v', '/subtype/v'])
  })

  it('(e2) the four reserved names equal RESERVED_DATA_KEYS', () => {
    for (const key of RESERVED_DATA_KEYS) {
      const d = { [key]: { v: C1 } }
      expect(run('scanner', d).data).toBe(d)
    }
    expect(RESERVED_DATA_KEYS).toHaveLength(4)
    const where = NEVER_REWRITTEN[0].where
    for (const key of RESERVED_DATA_KEYS) expect(where).toContain(`/${key}`)
  })

  it('(e3) every entry has a where and a reason of 30+ characters, and there are seven', () => {
    expect(NEVER_REWRITTEN).toHaveLength(7)
    for (const e of NEVER_REWRITTEN) {
      expect(e.where.length).toBeGreaterThan(0)
      expect(e.reason.length).toBeGreaterThanOrEqual(30)
    }
  })
})

describe('redactForDelivery: pointers and the write-time redactions', () => {
  it('(f) pointer escaping: a/b, m~n, ~1 and the empty key', () => {
    const out = run('scanner', { 'a/b': C1, 'm~n': `x ${C1}`, '~1': `${C1} y`, '': { '': C1 } })
    expect(fields(out)).toEqual(['/a~1b', '/m~0n', '/~01', '//'])
    for (const f of fields(out)) expect(resolve(out.data, f)).toContain('[REDACTED:denylist]')
    checkReplacements(out)
  })

  it('(g) redactions is dropped when something is replaced, and kept on the input', () => {
    const data = { command: `a ${C1}`, redactions: [{ field: 'command', hint: 'len 7' }] }
    const out = run('shell', data)
    expect('redactions' in out.data).toBe(false)
    expect(Object.keys(out.data)).toEqual(['command'])
    expect(data.redactions).toHaveLength(1)
    expect(data.command).toBe(`a ${C1}`)
  })

  it('(g) redactions with nothing to replace: the same reference', () => {
    const data = { command: 'ls', redactions: [{ field: 'command', hint: 'len 7' }] }
    expect(run('shell', data).data).toBe(data)
  })

  it('(h) the depth wrapper: a value with a quote and a backslash inside is replaced', () => {
    const canary = 'cnry5-q"uo\\te-0005'
    let deep: unknown = { leaf: `v=${canary}`, other: 1 }
    for (let i = 0; i < 70; i++) deep = { n: deep }
    const bounded = boundDataDepth({ subtype: 'x', deep: deep as Record<string, unknown> }).data
    expect(JSON.stringify(bounded)).toContain('_collapsed')
    const out = run('scanner', bounded, { denylist: [canary] })
    expect(out.replacements).toHaveLength(1)
    const field = out.replacements[0].field
    expect(field.endsWith('/_collapsed')).toBe(true)
    const wrapper = resolve(out.data, field) as string
    const once = JSON.stringify(canary).slice(1, -1)
    const twice = JSON.stringify(once).slice(1, -1)
    for (const form of [canary, once, twice]) expect(wrapper).not.toContain(form)
    expect(() => JSON.parse(wrapper)).not.toThrow()
    checkReplacements(out)
  })
})

describe('redactForDelivery: literal behaviour', () => {
  it('two occurrences in one leaf: one replacement, count 2', () => {
    const out = run('shell', { command: `${C1} and ${C1}` })
    expect(out.replacements).toHaveLength(1)
    expect(out.data.command).toBe('[REDACTED:denylist] and [REDACTED:denylist]')
    expect(out.hits).toEqual([{ field: '/command', rule: 'denylist', count: 2 }])
  })

  it('a value in both lists counts as denylist', () => {
    const out = run('shell', { command: C1 }, { denylist: [C1], lootValues: [C1] })
    expect(out.hits).toEqual([{ field: '/command', rule: 'denylist', count: 1 }])
  })

  it('when one literal begins another, the longer is replaced whole', () => {
    const out = run('shell', { command: 'run abc7-xyz9 now' }, { denylist: ['abc7-x', 'abc7-xyz9'] })
    expect(out.data.command).toBe('run [REDACTED:denylist] now')
    expect(out.hits[0].count).toBe(1)
  })

  it('two different literals that overlap merge into one span, rule of the first start', () => {
    const out = run('shell', { command: 'q ab1-cdef2 q' }, { denylist: ['ab1-cd'], lootValues: ['cd-x', 'cdef2'] })
    expect(out.data.command).toBe('q [REDACTED:denylist] q')
    const overlap = run('shell', { command: 'q ab1-cdef2 q' }, { denylist: ['cdef2'], lootValues: ['ab1-cde'] })
    expect(overlap.data.command).toBe('q [REDACTED:loot] q')
    expect(overlap.hits).toEqual([{ field: '/command', rule: 'loot', count: 1 }])
  })

  it('a match that overlaps an earlier one of the same literal is not left behind', () => {
    const out = run('shell', { command: 'p aXaXa p' }, { denylist: ['aXa'] })
    expect(out.data.command).toBe('p [REDACTED:denylist] p')
  })

  it('a different case is not replaced', () => {
    const data = { command: C1.toUpperCase() }
    expect(run('shell', data).data).toBe(data)
  })

  it('empty and non-string entries are ignored; an empty policy changes nothing', () => {
    const odd = { denylist: ['', 5, null, undefined, {}] as unknown as string[], lootValues: [''] }
    const data = { command: C1, n: 1, b: true, z: null, e: '' }
    expect(run('shell', data, odd).data).toBe(data)
    for (const ex of EXAMPLES) {
      expect(redactForDelivery({ agentType: ex.row.agentType, data: ex.row.data }, policyOf([], [])).data).toBe(ex.row.data)
    }
  })

  it('a value is found at any level of JSON escaping', () => {
    const canary = 'cnry6-q"b\\s-0006'
    const text = JSON.stringify({ body: JSON.stringify({ k: canary }) })
    const out = run('scanner', { text }, { denylist: [canary] })
    expect(out.data.text).not.toContain('cnry6')
    expect(() => JSON.parse(out.data.text as string)).not.toThrow()
  })

  it('the result does not depend on the order of the input lists', () => {
    const data = { a: 'x abc7-x ab1-cdef2 abc7-xyz9', b: C1 + C2 }
    const d = ['abc7-x', 'ab1-cd', C1, 'abc7-xyz9']
    const l = ['cdef2', C2, 'ab1-c']
    const one = redactForDelivery({ agentType: 'shell', data }, deliveryRedactionPolicy({ denylist: d, lootValues: l }))
    const two = redactForDelivery({ agentType: 'shell', data }, deliveryRedactionPolicy({ denylist: [...d].reverse(), lootValues: [...l].reverse() }))
    expect(two).toEqual(one)
  })

  it('two calls do not affect each other (no shared regex state)', () => {
    const policy = policyOf()
    // The first scan ends a match at the end of a long text, leaving lastIndex high.
    const long = { agentType: 'shell', data: { command: 'x'.repeat(500) + C1 } }
    expect(redactForDelivery(long, policy).data.command).toBe('x'.repeat(500) + '[REDACTED:denylist]')
    const short = { agentType: 'shell', data: { command: `${C1} y` } }
    expect(redactForDelivery(short, policy).data.command).toBe('[REDACTED:denylist] y')
    const row = { agentType: 'shell', data: { command: `a ${C1} b ${C1}` } }
    expect(redactForDelivery(row, policy)).toEqual(redactForDelivery(row, policy))
  })
})

describe('redactForDelivery: structure', () => {
  it('__proto__ as a JSON key: replaced, still an own key, Object.prototype untouched', () => {
    const data = JSON.parse(`{"__proto__":{"k":"${C1}"},"z":"keep"}`) as Record<string, unknown>
    const out = run('scanner', data)
    expect(Object.prototype.hasOwnProperty.call(out.data, '__proto__')).toBe(true)
    expect(Object.keys(out.data)).toEqual(['__proto__', 'z'])
    expect(fields(out)).toEqual(['/__proto__/k'])
    expect((Object.getOwnPropertyDescriptor(out.data, '__proto__')!.value as { k: string }).k).toBe('[REDACTED:denylist]')
    expect(({} as Record<string, unknown>).k).toBeUndefined()
    expect(Object.getPrototypeOf(out.data)).toBe(Object.prototype)
    expect(Object.getPrototypeOf(data)).toBe(Object.prototype)
  })

  it('too deep: a container past depth 256 is replaced whole, no throw', () => {
    let deep: Record<string, unknown> = { leaf: C1 }
    for (let i = 0; i < 300; i++) deep = { n: deep }
    const out = redactForDelivery({ agentType: 'scanner', data: deep }, policyOf())
    // `data` is depth 1, so /n/n/… with 255 keys reaches depth 256; the next container is depth 257.
    const expected = '/' + Array(256).fill('n').join('/')
    expect(fields(out)).toEqual([expected])
    expect(out.hits).toEqual([{ field: expected, rule: 'too-deep', count: 1 }])
    expect(resolve(out.data, expected)).toBe('[REDACTED:too-deep]')
    checkReplacements(out)
  })

  it('purity: the input is the same before and after, with unchanged subtrees shared', () => {
    const data = { command: `a ${C1}`, keep: { deep: [1, 'two'] }, list: [`${C1}`, 'x'] }
    const before = JSON.stringify(data)
    const out = run('shell', data)
    expect(JSON.stringify(data)).toBe(before)
    expect(out.data).not.toBe(data)
    expect(out.data.keep).toBe(data.keep)
    expect(Object.keys(out.data)).toEqual(['command', 'keep', 'list'])
  })

  it('idempotence: a second pass makes no further replacement', () => {
    const row = { agentType: 'scanner', data: { a: C1, h: { Cookie: HV }, l: [[`Authorization`, HV], C1] } }
    const policy = policyOf()
    const once = redactForDelivery(row, policy)
    expect(once.replacements.length).toBeGreaterThan(0)
    const again = redactForDelivery({ ...row, data: once.data }, policy)
    expect(again.replacements).toEqual([])
    expect(again.hits).toEqual([])
    expect(again.data).toBe(once.data)
  })
})

describe('redactForDelivery: header names hold for a whole subtree', () => {
  it('an object under a header name: every string below is replaced', () => {
    const out = run('scanner', { Authorization: { scheme: 'x', token: HV } })
    expect(out.data.Authorization).toEqual({ scheme: '[REDACTED:header]', token: '[REDACTED:header]' })
    expect(fields(out)).toEqual(['/Authorization/scheme', '/Authorization/token'])
    checkReplacements(out)
  })

  it('a pair under Cookie: both elements are replaced', () => {
    const out = run('scanner', { Cookie: [['sid', HV]] })
    expect(out.data.Cookie).toEqual([['[REDACTED:cookie]', '[REDACTED:cookie]']])
    expect(out.replacements).toHaveLength(2)
  })

  it('{ name, value } objects in an array (the HAR shape)', () => {
    const W = 'cnry5-other-0005'
    const out = run('scanner', { request_headers: [{ name: 'Authorization', value: HV }, { name: 'accept', value: W }] })
    expect(out.data.request_headers).toEqual([{ name: 'Authorization', value: '[REDACTED:header]' }, { name: 'accept', value: W }])
    expect(fields(out)).toEqual(['/request_headers/0/value'])
    const many = run('scanner', { h: [{ name: 'Set-Cookie', value: [HV, W] }, { name: 'X-Api-Key', value: { a: [HV] } }] })
    expect(many.data.h).toEqual([
      { name: 'Set-Cookie', value: ['[REDACTED:cookie]', '[REDACTED:cookie]'] },
      { name: 'X-Api-Key', value: { a: ['[REDACTED:header]'] } }
    ])
    checkReplacements(many)
  })

  it('not a { name, value } shape: not an array element, or the wrong case of a key', () => {
    const a = { h: { name: 'Authorization', value: HV } }
    expect(run('scanner', a).data).toBe(a)
    const b = { h: [{ Name: 'Authorization', value: HV }] }
    expect(run('scanner', b).data).toBe(b)
    const c = { h: [{ name: 'Authorization', Value: HV }] }
    expect(run('scanner', c).data).toBe(c)
  })

  it('the pair rule needs: an array element, exactly two elements, a string first', () => {
    for (const h of [['Authorization', HV], [['Authorization', HV, HV]], [[7, HV]], [[null, HV]]]) {
      const data = { request_headers: h }
      expect(run('scanner', data).data, JSON.stringify(h)).toBe(data)
    }
  })

  it('the same start in both lists: denylist, in each direction', () => {
    const shortDeny = run('shell', { c: 'p abc7-xyz9 p' }, { denylist: ['abc7-x'], lootValues: ['abc7-xyz9'] })
    const longDeny = run('shell', { c: 'p abc7-xyz9 p' }, { denylist: ['abc7-xyz9'], lootValues: ['abc7-x'] })
    for (const o of [shortDeny, longDeny]) {
      expect(o.data.c).toBe('p [REDACTED:denylist] p')
      expect(o.hits).toEqual([{ field: '/c', rule: 'denylist', count: 1 }])
    }
  })

  it('an empty string under a header name is left alone', () => {
    const data = { Authorization: '' }
    const out = run('scanner', data)
    expect(out.data).toBe(data)
    expect(out.replacements).toEqual([])
  })

  it('a literal that is part of the marker: pinned, idempotence holds only for other values', () => {
    const policy = deliveryRedactionPolicy({ denylist: ['REDACTED'], lootValues: [] })
    const row = { agentType: 'shell', data: { a: 'x REDACTED y', b: 'plain' } }
    const first = redactForDelivery(row, policy)
    expect(first.data.a).toBe('x [REDACTED:denylist] y')
    expect(first.data.b).toBe('plain')
    const second = redactForDelivery({ ...row, data: first.data }, policy)
    expect(second.data.a).toBe('x [[REDACTED:denylist]:denylist] y')
    expect(fields(second)).toEqual(['/a'])
  })
})
