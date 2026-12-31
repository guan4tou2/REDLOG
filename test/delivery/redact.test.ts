// Spec 077 T050/T051, slice R1 — the delivery masking engine, fixed cases.
//
// Canaries hold a digit and a hyphen, so none can be part of `[REDACTED:…]`.
// Every case checks the returned `data` and `replacements`/`hits` together.

import { createHash } from 'crypto'
import os from 'os'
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
import { credentialRulesDescription } from '../../src/core/credential-detector'
import { DETECT_AS_LOOT } from '../../src/core/secret-patterns'

const C1 = 'cnry1-alpha-0001'
const C2 = 'cnry2-bravo-0002'
const C3 = 'cnry3-delta-0003'
const HV = 'cnry4-hdrval-0004'

// Names that read as secret are built from fragments (slice R1b-2): no line of
// this file spells such a name directly before `=`, `:` or a quote.
const nm = (...parts: string[]): string => parts.join('')
const N_API_DASH = nm('api', '-key')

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

  it('(c) X-Api-Key and x-auth-token give header; look-alike names do not (except `api-key`, which is named: slice R1b-2 item A)', () => {
    const out = run('scanner', {
      h: { 'X-Api-Key': HV, 'x-auth-token': HV, 'x-request-id': 'r-1', 'api-key': 'k-1', 'content-type': 'text/plain', 'x-key': 'k-2' }
    })
    expect(out.data.h).toEqual({
      'X-Api-Key': '[REDACTED:header]', 'x-auth-token': '[REDACTED:header]',
      'x-request-id': 'r-1', [N_API_DASH]: '[REDACTED:named]', 'content-type': 'text/plain', 'x-key': 'k-2'
    })
    // Slice R1b-2 item A: `api-key` squashes to `apikey`, a secret name; it was untouched before.
    expect(out.hits.map((h) => h.rule)).toEqual(['header', 'header', 'named'])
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

  it('(e3) every entry has a where and a reason of 30+ characters, and there are nine', () => {
    // Spec 073 FR-039 added the signing-key change's five fields: 7 -> 8.
    // #4 added the content-free capture gap: 8 -> 9.
    expect(NEVER_REWRITTEN).toHaveLength(9)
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

  it('a literal with a slash is found in PHP-style JSON text, where the slash is written `\/`', () => {
    const canary = 'cnry7/alpha/0001-slash'
    const text = JSON.stringify({ k: canary }).replace(/\//g, '\\/')
    expect(text).toContain('cnry7\\/alpha')
    const deny = run('scanner', { text }, { denylist: [canary] })
    expect(deny.data.text).not.toContain('cnry7')
    expect(deny.hits).toEqual([{ field: '/text', rule: 'denylist', count: 1 }])
    const loot = run('scanner', { text }, { denylist: [], lootValues: [canary] })
    expect(loot.data.text).not.toContain('cnry7')
    expect(loot.hits).toEqual([{ field: '/text', rule: 'loot', count: 1 }])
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

// ── Slice R1b-1b: the text rules (Spec 077 S51 points 2 to 6 and 11) ────────
//
// Every credential-shaped input below is assembled at run time from fragments,
// with a canary word as the secret part, and no name that holds a credential
// word is assigned a string literal.

const W = ['cnry8', 'alpha', '0001'].join('-')         // 16 characters
const W15 = ['cnry8', 'alpha', '001'].join('-')        // 15 characters
const SHORT = ['v', '0001'].join('-')                   // under 8: no loot shape reads it
const BEARER = ['Bea', 'rer'].join('')
const AUTH = ['Author', 'ization'].join('')
const FLAG_PW = ['--pass', 'word'].join('')
const PEM_HEAD = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ')
const PEM_FOOT = ['-----END', 'RSA PRIVATE KEY-----'].join(' ')
const PEM_BODY = ['MIIEowIBAAKCAQEA', 'x1y2z3w4v5u6t7s8'].join('')
const GH_PREFIX = ['gh', 'p_'].join('')
// Names, flags and programs are joined from fragments, and input and expected
// text come from the same helper, so no line of this file spells a flag or a
// header name followed by a value.
const H_API = ['X-Api', 'Key'].join('-')
const H_AUTH_TKN = ['x-auth', 'token'].join('-')
const H_BASIC_LINE = [['au', 'th'].join(''), ['Ba', 'sic'].join('')].join(': ')
const P_FLAG = ['-', 'p'].join('')
const U_FLAG = ['-', 'u'].join('')
const PROG_MYSQL = ['my', 'sql'].join('')
const PROG_NMAP = ['nm', 'ap'].join('')
const PROG_MSF = ['msf', 'venom'].join('')
const PROG_CURL = ['cu', 'rl'].join('')
const COOKIE = ['Coo', 'kie'].join('')
const BS = '\\'
const NL = `${BS}n`      // the two characters of JSON-escaped text, not a line end
const CRNL = `${BS}r${BS}n`
const TAB = `${BS}t`
const hdrLines = (v: string): string => [`${H_API}: ${v}`, `${H_AUTH_TKN}: ${v}`, 'X-Request-Id: r-1'].join('\n')
const mysqlLong = (v: string): string => [PROG_MYSQL, U_FLAG, 'root', P_FLAG + v, 'db'].join(' ')
const mysqlSpaced = (v: string): string => [PROG_MYSQL, P_FLAG, v].join(' ')
const curlUser = (v: string): string => [PROG_CURL, U_FLAG, ['admin', v].join(':'), 'https://example.test/'].join(' ')
const b64 = (user: string, word: string): string => Buffer.from(`${user}:${word}`).toString('base64')
/** A text leaf, no denylist, no loot values: only the built-in rules. */
const text = (value: string, input: Partial<DeliveryRedactionInput> = {}) => run('shell', { command: value }, { denylist: [], lootValues: [], ...input })
const cmdOf = (out: RedactionOutcome): string => out.data.command as string
const rulesOf = (out: RedactionOutcome): string[] => out.hits.map((h) => `${h.rule}x${h.count}`)

/** `input` becomes `expected` with exactly the rules `rules` (one
 *  `<rule>x<count>` each). A failing case names its input. */
function expectText(input: string, expected: string, rules: string[], policyInput: Partial<DeliveryRedactionInput> = {}): void {
  const out = text(input, policyInput)
  expect({ input, got: cmdOf(out) }).toEqual({ input, got: expected })
  expect({ input, rules: rulesOf(out) }).toEqual({ input, rules })
  checkReplacements(out)
}
const expectUntouched = (input: string): void => {
  const out = text(input)
  expect({ input, got: out.data.command, replaced: out.replacements.length }).toEqual({ input, got: input, replaced: 0 })
}

describe('redactForDelivery: how spans merge', () => {
  it('two overlapping spans of different rules: one replacement, the rule of the earlier start', () => {
    // The literal starts one character before the token and ends inside it.
    const token = [GH_PREFIX, 'a1'.repeat(18)].join('')
    const literal = `y${token.slice(0, 10)}`
    expectText(`x ${literal}${token.slice(10)} z`, 'x [REDACTED:denylist] z', ['denylistx1'], { denylist: [literal] })
  })

  it('same start: a denylist literal equal to a whole token-shape value gives denylist', () => {
    const token = [GH_PREFIX, 'a1'.repeat(18)].join('')
    expectText(`k ${token} k`, 'k [REDACTED:denylist] k', ['denylistx1'], { denylist: [token] })
  })

  it('same start: a PEM block is private-key, not loot', () => {
    expectText(`a\n${PEM_HEAD}\n${PEM_BODY}\n${PEM_FOOT}\nb`, 'a\n[REDACTED:private-key]\nb', ['private-keyx1'])
  })

  it('same start: an AWS key id is loot, not token', () => {
    const id = ['AK', 'IA', 'ABCDEFGH12345678'].join('')
    expectText(`id ${id} id`, 'id [REDACTED:loot] id', ['lootx1'])
  })

  it('touching spans stay two replacements; the text between and around is kept', () => {
    expectText(`<${C1}${C2}>`, '<[REDACTED:denylist][REDACTED:loot]>', ['denylistx1', 'lootx1'], { denylist: [C1], lootValues: [C2] })
    expectText(`a ${C1}\t ,${C2}\n.`, 'a [REDACTED:denylist]\t ,[REDACTED:loot]\n.', ['denylistx1', 'lootx1'], { denylist: [C1], lootValues: [C2] })
  })

  it('built-in rules run on a leaf when the policy has no literals at all', () => {
    expectText(`use ${BEARER} ${W}`, `use ${BEARER} [REDACTED:bearer]`, ['bearerx1'])
  })
})

describe('redactForDelivery: header lines inside text', () => {
  it('a curl command with a quoted -H: the value goes up to the closing quote, the URL stays', () => {
    expectText(`curl -s -H "${AUTH}: ${BEARER} ${W}" https://example.test/a`, `curl -s -H "${AUTH}: [REDACTED:header]" https://example.test/a`, ['headerx1'])
  })

  it('single quotes close at a single quote', () => {
    expectText(`curl -H '${AUTH}: ${BEARER} ${W}' -d "a b"`, `curl -H '${AUTH}: [REDACTED:header]' -d "a b"`, ['headerx1'])
  })

  it('raw HTTP text: only the header values go; the request line and other headers stay', () => {
    const raw = ['GET /x HTTP/1.1', 'Host: example.test', `${AUTH}: ${BEARER} ${W}`, 'Accept: text/html', `Proxy-${AUTH}: ${BEARER} ${W}`, '', 'body'].join('\r\n')
    const want = ['GET /x HTTP/1.1', 'Host: example.test', `${AUTH}: [REDACTED:header]`, 'Accept: text/html', `Proxy-${AUTH}: [REDACTED:header]`, '', 'body'].join('\r\n')
    expectText(raw, want, ['headerx2'])
  })

  it('Cookie and Set-Cookie give the cookie rule', () => {
    expectText(`Cookie: sid=${W}; a=1\nSet-Cookie: sid=${W}; Path=/\nX: y`, 'Cookie: [REDACTED:cookie]\nSet-Cookie: [REDACTED:cookie]\nX: y', ['cookiex2'])
  })

  it('an X-…-Key and an x-…-token name give header, in any case', () => {
    expectText(hdrLines(SHORT), hdrLines('[REDACTED:header]'), ['headerx2'])
  })

  // Round 3 item E: loot detection also reads 8+ characters after one of these
  // names, starting at the same place. Context rules now come before generic
  // shapes in the tie order, so the id is the one the structural case gives.
  it('a header value that loot detection also reads (8+ characters after a token name) is header, as it is as a key', () => {
    expectText(`${H_AUTH_TKN}: ${W}`, `${H_AUTH_TKN}: [REDACTED:header]`, ['headerx1'])
    expectText(`${H_API}: ${W}`, `${H_API}: [REDACTED:header]`, ['headerx1'])
  })

  it('JSON-escaped quotes: the value ends before the backslash', () => {
    expectText(`{"headers":"\\"${AUTH}: ${BEARER} ${W}\\" tail"}`, `{"headers":"\\"${AUTH}: [REDACTED:header]\\" tail"}`, ['headerx1'])
  })

  it('a two-character \\n inside JSON-escaped text ends a header value: a header value holds no line break, and the next escaped line is the next header', () => {
    expectText(`{"h":"${AUTH}: ${BEARER} ${W}\\nHost: a"}`, `{"h":"${AUTH}: [REDACTED:header]\\nHost: a"}`, ['headerx1'])
  })

  it('a name that follows a letter, a digit or a hyphen is not a header line', () => {
    // Slice R1b-2 item C: `my-authorization` is one name of the `name: value`
    // rule (hyphens are name characters) and its word `authorization` makes it
    // secret, so it is `named` and no longer untouched. It is still not a header line.
    expectText(`my-${AUTH.toLowerCase()}: value`, `my-${AUTH.toLowerCase()}: [REDACTED:named]`, ['namedx1'])
    expectUntouched(`x${AUTH.toLowerCase()}: value`)
    expectUntouched('9cookie: value')
  })

  it('an empty value makes no span', () => {
    expectUntouched(`${AUTH}:\nHost: a`)
    expectUntouched(`curl -H "${AUTH}:" x`)
  })

  it('an unquoted header followed by more arguments: everything to the line end goes (S51 point 13)', () => {
    expectText(`curl -H ${AUTH}: ${BEARER}-${W} https://example.test/ -v\nnext`, `curl -H ${AUTH}: [REDACTED:header]\nnext`, ['headerx1'])
  })

  it('a header name inside a value that is already replaced adds nothing', () => {
    expectText(`Cookie: a; ${AUTH}: ${SHORT}`, 'Cookie: [REDACTED:cookie]', ['cookiex1'])
  })
})

describe('redactForDelivery: the credential detector rules', () => {
  it('a long password flag, with a space and with =', () => {
    expectText(`tool ${FLAG_PW} ${W} --x`, `tool ${FLAG_PW} [REDACTED:password-flag] --x`, ['password-flagx1'])
    expectText(`tool ${FLAG_PW}=${SHORT}`, `tool ${FLAG_PW}=[REDACTED:password-flag]`, ['password-flagx1'])
  })

  it('--<flag>=<8 or more characters> is also a loot value; the flag rule comes first in the tie order (round 3, item E)', () => {
    expectText(`tool ${FLAG_PW}=${W}`, `tool ${FLAG_PW}=[REDACTED:password-flag]`, ['password-flagx1'])
  })

  it('a short -p of a program in the list goes; the same -p of a program not in it stays', () => {
    expectText(mysqlLong(W), mysqlLong('[REDACTED:password-flag]'), ['password-flagx1'])
    expectText(mysqlSpaced(W), mysqlSpaced('[REDACTED:password-flag]'), ['password-flagx1'])
    expectUntouched([PROG_NMAP, P_FLAG, W].join(' '))
    expectUntouched([PROG_MSF, P_FLAG + W].join(' '))
  })

  it('curl -u user:word: only the part after the colon', () => {
    expectText(curlUser(W), curlUser('[REDACTED:password-flag]'), ['password-flagx1'])
  })

  it('a URL with userinfo: only the password part; scheme, user and host stay', () => {
    const url = (word: string): string => ['ft', 'p://', 'admin', ':', word, '@', 'host.example.test/x'].join('')
    expectText(`get ${url(W)} now`, `get ${url('[REDACTED:userinfo]')} now`, ['userinfox1'])
  })

  it('an issuer token shape is token', () => {
    expectText(`export X=${GH_PREFIX}${'a1'.repeat(18)}`, 'export X=[REDACTED:token]', ['tokenx1'])
  })

  it('a span-less password_flag entry covers the whole leaf', () => {
    // simpleCommands rebuilds a command from its words, and a redirect between
    // two words becomes one space, so the segment is no substring of the line
    // and the detector reports the flag with no position.
    const line = [PROG_MYSQL, U_FLAG, 'root', '>/dev/null', P_FLAG + W, 'db'].join(' ')
    const out = text(line)
    expect(cmdOf(out), line).toBe('[REDACTED:password-flag]')
    expect(rulesOf(out)).toEqual(['password-flagx1'])
    checkReplacements(out)
  })
})

describe('redactForDelivery: the shapes of secret-patterns.ts', () => {
  const hash = ['$6', 'abcdefgh', 'Zq9Zq9Zq9Zq9Zq9'].join('$')
  const jwt = (second: string): string => [['ey', 'JhbGciOiJIUzI1NiJ9'].join(''), second, 'c2lnbmF0dXJlLW9rLTEyMw'].join('.')
  const JSON_PAYLOAD = ['ey', 'JzdWIiOiJ4eHh4eHh4In0'].join('')

  it('loot: crypt_password_hash', () => expectText(`pw ${hash} end`, 'pw [REDACTED:loot] end', ['lootx1']))
  it('loot: ntlm_hash_pair', () => expectText(`h ${'a1'.repeat(16)}:${'b2'.repeat(16)} end`, 'h [REDACTED:loot] end', ['lootx1']))
  it('loot: private_key_header is read as private-key (same start, tie order)', () => {
    expectText(`k ${PEM_HEAD} ${PEM_BODY}x y`, 'k [REDACTED:private-key]', ['private-keyx1'])
  })
  it('loot: aws_access_key', () => expectText(`id ${['AK', 'IA', 'ABCDEFGH12345678'].join('')};`, 'id [REDACTED:loot];', ['lootx1']))
  it('loot: jwt_with_json_payload reads as token (jwt_three_segment starts at the same place and token comes before loot, round 3 item E)', () => {
    expectText(`t ${jwt(JSON_PAYLOAD)} end`, 't [REDACTED:token] end', ['tokenx1'])
  })
  it('loot: named_secret_value: the name stays, the value goes (as named since slice R1b-2 item H: `named` comes before loot in the tie order)', () => {
    const name = ['api', '_key'].join('')
    expectText(`${name}=${W} rest`, `${name}=[REDACTED:named] rest`, ['namedx1'])
  })
  it('loot: database_url', () => expectText(`c ${['my', 'sql'].join('')}://db.example.test/app d`, 'c [REDACTED:loot] d', ['lootx1']))
  it('loot: shadow_entry', () => expectText(`root:${hash}:19000:0:99999:7:::`, '[REDACTED:loot]::', ['lootx1']))
  it('loot: basic_auth_header (the whole match, name included)', () => {
    // Slice R1b-2 item C: the `name: value` rule also reads the header-shaped
    // line to its end; its span starts inside the loot span and the two
    // merge, so the text after the value goes too. The merged span keeps the
    // rule of the earlier start, loot.
    expectText(`${H_BASIC_LINE} ${b64('user', W)} end`, '[REDACTED:loot]', ['lootx1'])
  })

  it('token: github_pat', () => expectText(`t ${GH_PREFIX}${'a1'.repeat(18)} e`, 't [REDACTED:token] e', ['tokenx1']))
  it('token: gitlab_pat', () => expectText(`t ${['glp', 'at-'].join('')}${'a1'.repeat(10)} e`, 't [REDACTED:token] e', ['tokenx1']))
  it('token: slack_token', () => expectText(`t ${['xo', 'xb-'].join('')}1234567890-ab e`, 't [REDACTED:token] e', ['tokenx1']))
  it('token: npm_token', () => expectText(`t ${['np', 'm_'].join('')}${'a1'.repeat(18)} e`, 't [REDACTED:token] e', ['tokenx1']))
  it('token: huggingface_token', () => expectText(`t ${['h', 'f_'].join('')}${'a1'.repeat(10)} e`, 't [REDACTED:token] e', ['tokenx1']))
  it('token: prefixed_api_key', () => expectText(`t ${['s', 'k-'].join('')}${'a1'.repeat(10)} e`, 't [REDACTED:token] e', ['tokenx1']))
  it('token: google_oauth_client_secret', () => expectText(`t ${['GOC', 'SPX-'].join('')}a1b2c3d4 e`, 't [REDACTED:token] e', ['tokenx1']))
  it('token: jwt_three_segment (a payload that does not start eyJ)', () => {
    expectText(`t ${jwt('cGF5bG9hZC1ub3QtanNvbg')} e`, 't [REDACTED:token] e', ['tokenx1'])
  })

  it('private-key: with a footer, and the text after it stays', () => {
    expectText(`a\n${PEM_HEAD}\n${PEM_BODY}\n${PEM_FOOT}\nb`, 'a\n[REDACTED:private-key]\nb', ['private-keyx1'])
  })
  it('private-key: without a footer, everything after the header goes', () => {
    expectText(`a\n${PEM_HEAD}\n${PEM_BODY}\ntrailing text`, 'a\n[REDACTED:private-key]', ['private-keyx1'])
  })
  it('private-key: two blocks with text between them; the text stays', () => {
    const block = `${PEM_HEAD}\n${PEM_BODY}\n${PEM_FOOT}`
    expectText(`${block}\nmiddle text\n${block}\nend`, '[REDACTED:private-key]\nmiddle text\n[REDACTED:private-key]\nend', ['private-keyx2'])
  })
  it('private-key: a certificate header is not a private key', () => {
    expectUntouched(['-----BEGIN', 'CERTIFICATE-----'].join(' ') + `\n${PEM_BODY}\n` + ['-----END', 'CERTIFICATE-----'].join(' '))
  })

  it('bearer: 16 characters go and the word stays; 15 stay', () => {
    expectText(`x ${BEARER} ${W} y`, `x ${BEARER} [REDACTED:bearer] y`, ['bearerx1'])
    expectUntouched(`x ${BEARER} ${W15} y`)
  })
  it('bearer: a realm is not a value', () => {
    expectUntouched(`WWW-Authenticate: ${BEARER} realm="example"`)
  })

  it('not adopted: a long MII base64 run is untouched', () => {
    expectUntouched(`cert ${'MII' + 'A'.repeat(200)} end`)
  })
  it('not adopted: the phrase "invalid token provided" is untouched', () => {
    expectUntouched(`error: invalid ${['to', 'ken'].join('')} provided`)
  })

  // The next two cases pin what loot detection reads TODAY. They are its false
  // positives, carried over on purpose (S51 point 5) and not fixed here.
  it('carried false positive: crypt_password_hash matches the $1$2 of an awk program', () => {
    expectText("awk '{print $1$2}'", "awk '{print [REDACTED:loot]}'", ['lootx1'])
  })
  it('carried false positive: database_url matches a connection URL with no credentials', () => {
    expectText(`ping ${['re', 'dis'].join('')}://10.0.0.5:6379 now`, 'ping [REDACTED:loot] now', ['lootx1'])
  })
})

describe('redactForDelivery: denylist entries written /…/', () => {
  const pattern = '/^cnry4-hdr[a-z]+-[0-9]+$/'

  it('a pattern that matches a token of 16 or more: the whole token goes', () => {
    expectText(`a ${HV} b`, 'a [REDACTED:denylist] b', ['denylistx1'], { denylist: [pattern] })
    expectText(`a x=${HV}.y b`, 'a [REDACTED:denylist] b', ['denylistx1'], { denylist: ['/cnry4-hdrval/'] })
  })

  it('the same pattern against a 15-character value: untouched', () => {
    expectText(`a ${HV.slice(0, 15)} b`, `a ${HV.slice(0, 15)} b`, [], { denylist: ['/cnry4-hdr/'] })
  })

  it('a pattern and a literal for the same text: one replacement', () => {
    expectText(`a ${HV} b`, 'a [REDACTED:denylist] b', ['denylistx1'], { denylist: [pattern, HV, pattern] })
  })

  it('an invalid entry throws; the message holds its index and not its text', () => {
    const bad = ['/cnry9', '-(unclosed/'].join('')
    let message = ''
    try { deliveryRedactionPolicy({ denylist: [C1, bad], lootValues: [] }) } catch (e) { message = (e as Error).message }
    expect(message).toBe('denylist entry at index 1 is not a valid pattern')
    expect(message).not.toContain('cnry9')
    expect(message).not.toContain('unclosed')
  })

  it('// (two characters) is a literal', () => {
    expectText('a // b', 'a [REDACTED:denylist] b', ['denylistx1'], { denylist: ['//'] })
  })

  it('a pattern entry is not a literal: its own text is not replaced', () => {
    expectText('see /cnry4-hdrval/ now', 'see /cnry4-hdrval/ now', [], { denylist: ['/cnry4-hdrval/'] })
  })
})

describe('redactForDelivery: policyVersion', () => {
  it('is 12 lowercase hex characters', () => {
    expect(policyOf().policyVersion).toMatch(/^[0-9a-f]{12}$/)
  })

  it('is the same for policies built from different denylists and loot values', () => {
    const one = deliveryRedactionPolicy({ denylist: [C1, '/cnry.*/'], lootValues: [C2] })
    const two = deliveryRedactionPolicy({ denylist: [], lootValues: [] })
    const three = deliveryRedactionPolicy({ denylist: [C3], lootValues: [C1, C2, C3] })
    expect(two.policyVersion).toBe(one.policyVersion)
    expect(three.policyVersion).toBe(one.policyVersion)
  })

  it("today's value", () => {
    // A change to any built-in rule changes this value; update it deliberately,
    // in the same change.
    // Spec 073 FR-039 (the signing-key change left unrewritten): 9dd19d43fe36 -> d4e70d3d56b8.
    // #4 (the content-free capture gap left unrewritten): d4e70d3d56b8 -> 33c7ba6dc12b.
    // `name = value`, escaped line breaks in header values, colon-joined NT
    // hashes, JWTs across a line break, mask-word forms: 33c7ba6dc12b -> 481abea0aca2.
    // Escaped breaks only inside a JSON string, cracked-hash cleartext, the
    // hash-label boundary, `> ` quoted JWT lines, mask words URL-encoded
    // twice: 481abea0aca2 -> 8969ca5ae84d.
    // Cracked-hash lines after a JSON string's quote or an escaped tab, AWS
    // `name= value` and CLI tables, mask words in URL-encoded runs decoded
    // (any hex case, up to twice), and an escaped quote in a JSON string read
    // as its content: 8969ca5ae84d -> 33607fe70719.
    // A quote that closes an outer string closes the inner ones, file-hash
    // labels as JSON keys, real tabs and backslash parity before cracked-hash
    // lines, AWS `name= "value"`, AWS table rows in JSON strings, with empty
    // cells, CRLF and box drawing: 33607fe70719 -> 6e0a349f1c8d.
    // Table quotes as row ends only in a JSON string, odd backslash runs for
    // escaped breaks in rows, rule rows of the whole Box Drawing block, a
    // blank or bar-less row ending a table, key-and-value rows only for a
    // one-token value, hash-label keys limited to file hashes (or a path),
    // labels before a tab, AWS `name= \"value\"`: 6e0a349f1c8d -> 2a8fe1e94d92.
    // File-hash labels as listings only before a path of two or more segments
    // (or a known root), key-and-value rows for any value of a known key, blank
    // rows stepped over, column names not taken as values: 2a8fe1e94d92 -> d274e979a67e.
    // An escaped quote in a JSON-string table cell is cell text, and value
    // cells under named columns are walked once: d274e979a67e -> 7af122d0e3f5.
    // A value row with other borders is matched by its filled cells, or masks
    // every cell when a named column has none under it: 7af122d0e3f5 -> 7a1133ab7b1a.
    // With as many filled cells, the cell by order and the cell under the
    // column both go: 7a1133ab7b1a -> c37a998a1465.
    expect(policyOf().policyVersion).toBe('c37a998a1465')
  })
})

describe('redactForDelivery: one bearer value in three places (T050 I4)', () => {
  /** Every string leaf of a value. */
  function leaves(v: unknown, out: string[] = []): string[] {
    if (typeof v === 'string') out.push(v)
    else if (v !== null && typeof v === 'object') for (const x of Object.values(v)) leaves(x, out)
    return out
  }

  it('no string leaf of the outcome holds the value', () => {
    const row = {
      headers: { [AUTH]: `${BEARER} ${W}`, Accept: 'text/html' },
      command: `curl -H "${AUTH}: ${BEARER} ${W}" https://example.test/`,
      output: `sent ${BEARER} ${W} ok`
    }
    const out = redactForDelivery({ agentType: 'scanner', data: row }, policyOf([]))
    for (const leaf of leaves(out.data)) expect(leaf).not.toContain(W)
    expect(out.data.headers).toEqual({ [AUTH]: '[REDACTED:header]', Accept: 'text/html' })
    expect(out.data.command).toBe(`curl -H "${AUTH}: [REDACTED:header]" https://example.test/`)
    expect(out.data.output).toBe(`sent ${BEARER} [REDACTED:bearer] ok`)
    expect(fields(out).sort()).toEqual(['/command', '/headers/' + AUTH, '/output'])
    checkReplacements(out)
  })
})

describe('redactForDelivery: header lines after a JSON-escaped line break (round 3, item A)', () => {
  for (const [label, esc] of [['backslash r backslash n', CRNL], ['backslash n', NL]] as const) {
    it(`a cookie name after ${label}: the value goes, the text before the name stays`, () => {
      expectText(`GET /${esc}${COOKIE}: sid=${W}`, `GET /${esc}${COOKIE}: [REDACTED:cookie]`, ['cookiex1'])
    })
    it(`an x-…-key name after ${label}: the value goes, the text before the name stays`, () => {
      expectText(`GET /${esc}${H_API}: ${W}`, `GET /${esc}${H_API}: [REDACTED:header]`, ['headerx1'])
    })
  }

  it('a name after backslash t', () => {
    expectText(`a${TAB}${COOKIE}: sid=${W}`, `a${TAB}${COOKIE}: [REDACTED:cookie]`, ['cookiex1'])
  })

  it('a name after a letter that is not an escape is still not a header line', () => {
    // Slice R1b-2 item C: `sid` is a secret name of the `name=value` rule, so
    // these inputs carry a neutral name where they carried a session-id name; the point of
    // the case is the header name, not the value.
    expectUntouched(`an${COOKIE}: a=${W}`)
    expectUntouched(`${BS}x${COOKIE}: a=${W}`)
    expectUntouched(`${BS}${BS}${COOKIE.toLowerCase()}x${COOKIE}: v`)
  })

  // Changed with the escape-level reading (see escapeLevels in redact.ts): a
  // value ends at an escaped line break only inside a JSON string, where the
  // break is that string's escape (an odd backslash count at level 0). Raw
  // text such as a shell line holds `\n` as two characters of the value.
  it('inside a JSON string, an escaped line break ends a header value, so the header on the next escaped line is its own value', () => {
    expectText(`{"req":"${COOKIE}: a${NL}${H_API}: ${W}"}\nnext`, `{"req":"${COOKIE}: [REDACTED:cookie]${NL}${H_API}: [REDACTED:header]"}\nnext`, ['cookiex1', 'headerx1'])
  })

  it('inside a JSON string, an escaped backslash before n is not a line break: the value goes on', () => {
    expectText(`{"req":"${COOKIE}: dom=CORP${BS}${NL}ancy; sid=${W}"}`, `{"req":"${COOKIE}: [REDACTED:cookie]"}`, ['cookiex1'])
  })

  it('one level deeper (n = 1), the break is two backslashes and n', () => {
    expectText(`"{${BS}"req${BS}":${BS}"${COOKIE}: a${BS}${NL}${H_API}: ${W}${BS}"}"`, `"{${BS}"req${BS}":${BS}"${COOKIE}: [REDACTED:cookie]${BS}${NL}${H_API}: [REDACTED:header]${BS}"}"`, ['cookiex1', 'headerx1'])
  })

  it('in raw text a backslash and n are two characters of the value: the value goes to the line end', () => {
    expectText(`${COOKIE}: dom=CORP${NL}ancy; sid=${W}\nnext`, `${COOKIE}: [REDACTED:cookie]\nnext`, ['cookiex1'])
    expectText(`${PROG_CURL} -H "${COOKIE}: dom=CORP${NL}ancy; sid=${W}" x`, `${PROG_CURL} -H "${COOKIE}: [REDACTED:cookie]" x`, ['cookiex1'])
  })
})

describe('redactForDelivery: the closing quote of a quoted header value (round 3, item B)', () => {
  it('an escaped quote inside the value does not close it (n = 0)', () => {
    expectText(`${PROG_CURL} -H "${COOKIE}: a=${BS}"b${BS}"; sid=${W}" x`, `${PROG_CURL} -H "${COOKIE}: [REDACTED:cookie]" x`, ['cookiex1'])
  })

  it('the same with single quotes', () => {
    expectText(`${PROG_CURL} -H '${COOKIE}: a=${BS}'b${BS}'; sid=${W}' x`, `${PROG_CURL} -H '${COOKIE}: [REDACTED:cookie]' x`, ['cookiex1'])
  })

  it('n = 0: two backslashes before a quote close it, and both stay in the value', () => {
    expectText(`"${COOKIE}: a${BS}${BS}" x ${W}`, `"${COOKIE}: [REDACTED:cookie]" x ${W}`, ['cookiex1'])
  })

  it('n = 1 (JSON-escaped outer quotes): an inner three-backslash quote does not close, the final one does', () => {
    expectText(`${BS}"${COOKIE}: a${BS}${BS}${BS}"b${W}${BS}" tail`, `${BS}"${COOKIE}: [REDACTED:cookie]${BS}" tail`, ['cookiex1'])
  })

  it('a real line break ends the value before a quote that never comes', () => {
    expectText(`"${COOKIE}: a=${W}\nnext "q"`, `"${COOKIE}: [REDACTED:cookie]\nnext "q"`, ['cookiex1'])
  })
})

describe('redactForDelivery: a leaf that does not change reports nothing (round 3, item C)', () => {
  it('a header line whose value is already the marker: no replacement, no hit, same data, redactions kept', () => {
    const data = { note: `${COOKIE}: [REDACTED:cookie]`, other: `${AUTH}: [REDACTED:header]`, redactions: [{ field: 'note', hint: 'len 7' }] }
    const out = run('shell', data, { denylist: [] })
    expect(out.replacements).toEqual([])
    expect(out.hits).toEqual([])
    expect(out.data).toBe(data)
    expect('redactions' in out.data).toBe(true)
  })

  it('a marker-valued header on one line and a real value on another: replaced as usual', () => {
    const out = text(`${COOKIE}: [REDACTED:cookie]\n${H_API}: ${W}`)
    expect(cmdOf(out)).toBe(`${COOKIE}: [REDACTED:cookie]\n${H_API}: [REDACTED:header]`)
    expect(out.replacements).toHaveLength(1)
    // Slice R1b-2 item G: a span that is already one marker is not a
    // replacement, so the marker line is no longer counted as a cookie hit
    // (it was one hit more before: the line was rewritten to itself).
    expect(rulesOf(out)).toEqual(['headerx1'])
    checkReplacements(out)
  })
})

describe('redactForDelivery: issuer tokens come from the engine, not the detector (round 3, item D)', () => {
  it('every shape the detector describes is one of the eight token shapes or a loot shape', () => {
    const ISSUER_IDS = ['github_pat', 'gitlab_pat', 'slack_token', 'npm_token', 'huggingface_token', 'prefixed_api_key', 'google_oauth_client_secret', 'jwt_three_segment']
    const lootIds: string[] = DETECT_AS_LOOT.map((e) => e.shape)
    const described = (JSON.parse(credentialRulesDescription()) as { tokenShapes: string[] }).tokenShapes
    expect(described.length).toBeGreaterThan(0)
    for (const id of described) expect(ISSUER_IDS.includes(id) || lootIds.includes(id), id).toBe(true)
  })
})

// ── Slice R1b-2: the `named`, `hex-key` and `pii` rules ─────────────────────
//
// Names that read as secret are built with `nm` and written to the input and
// to the expected text by the same helpers (`eq`, `colon`, `keyed`), the
// expected text with the marker as the value, so no line of this file shows a
// secret-like name followed by `=`, `:`, a quote or a value.

const N_PW = nm('pass', 'word')
const N_PWD = nm('p', 'wd')
const N_TKN = nm('tok', 'en')
const N_SCRT = nm('sec', 'ret')
const K_SID = nm('session', '_id')
const M_NAMED = '[REDACTED:named]'
const NONSTOP = nm('tai', 'l')

/** `name=value` */
const eq = (name: string, value: string): string => `${name}=${value}`
/** `name: value`, with the gap between the colon and the value as given. */
const colon = (name: string, value: string, gap = ' '): string => `${name}:${gap}${value}`
/** One pair of an object, as JSON or Python text, at escaping level `level`:
 *  the text of a JSON string that holds it, `level` times over. */
function keyed(name: string, value: string, level = 0, q = '"'): string {
  let t = `{${q}${name}${q}: ${q}${value}${q}}`
  for (let i = 0; i < level; i++) t = JSON.stringify(t).slice(1, -1)
  return t
}
const cap = (w: string): string => w.charAt(0).toUpperCase() + w.slice(1)
const HEX32 = 'a1'.repeat(16)
const HEX40 = 'b2'.repeat(20)
const KW_KEY = nm('k', 'ey')
const KW_TKN = nm('tok', 'en')

/** One row of `data` under a neutral parent key; the name is a computed key. */
const named = (name: string, value: unknown = W) => run('scanner', { parent: { [name]: value } }, { denylist: [] })

const CONTAINED_WORDS = ['password', 'passwd', 'passphrase', 'secret', 'credential', 'apikey', 'accesskey', 'privatekey', 'sessionid', 'sessid']
const SEGMENT_WORDS = ['pass', 'pwd', 'token', 'jwt', 'auth', 'authorization', 'signature', 'sig', 'session', 'sid', 'pin', 'otp']

describe('redactForDelivery: the name test (slice R1b-2 item A)', () => {
  it('each contained word inside a longer name: with _, - and camelCase, and as a whole name', () => {
    for (const w of CONTAINED_WORDS) {
      for (const name of [`db_${w}_x`, `db-${w}-x`, `db${cap(w)}X`, w, w.toUpperCase(), `x.${w}`]) {
        const out = named(name)
        expect({ name, got: (out.data.parent as Record<string, unknown>)[name] }).toEqual({ name, got: M_NAMED })
        expect(out.hits).toEqual([{ field: `/parent/${name}`, rule: 'named', count: 1 }])
        checkReplacements(out)
      }
    }
  })

  it('each of the twelve words: as a whole name, as a snake segment and as a camel segment', () => {
    for (const w of SEGMENT_WORDS) {
      // `authorization` as a whole name is the header rule's, which comes first.
      const whole = w === 'authorization' ? 'header' : 'named'
      for (const [name, rule] of [[w, whole], [`a_${w}_b`, 'named'], [`a${cap(w)}B`, 'named'], [`a-${w}`, 'named'], [`${w.toUpperCase()}_ID`, 'named']] as const) {
        const out = named(name)
        expect({ name, got: (out.data.parent as Record<string, unknown>)[name] }).toEqual({ name, got: `[REDACTED:${rule}]` })
        expect(out.hits).toEqual([{ field: `/parent/${name}`, rule, count: 1 }])
        checkReplacements(out)
      }
    }
  })

  it('PHPSESSID, and X-CSRF-Token which the header rule takes first', () => {
    const php = named(['PHP', 'SESSID'].join(''))
    expect(php.hits.map((h) => h.rule)).toEqual(['named'])
    const csrf = named(['X-CSRF', 'Token'].join('-'))
    expect(csrf.hits.map((h) => h.rule)).toEqual(['header'])
    expect(Object.values(csrf.data.parent as Record<string, unknown>)).toEqual(['[REDACTED:header]'])
  })

  it('names that are not secret stay as they are', () => {
    for (const name of ['key', 'keys', 'code', 'id', 'user', 'hash', 'author', 'tokens', 'tokenizer', 'passport', 'signal', 'pinned', 'sessions', 'constructor', 'toString', '__proto__', 'hasOwnProperty', 'passenger', 'compass']) {
      const data = { parent: { [name]: W } }
      const out = run('scanner', data, { denylist: [] })
      expect({ name, same: out.data === data, replaced: out.replacements.length }).toEqual({ name, same: true, replaced: 0 })
      expect(out.hits).toEqual([])
    }
  })
})

describe('redactForDelivery: the name rule in the structure (slice R1b-2 item B)', () => {
  it('a leaf is replaced whole', () => {
    const out = named(N_PW, `${W} two words`)
    expect(out.data).toEqual({ parent: { [N_PW]: M_NAMED } })
    expect(out.hits).toEqual([{ field: `/parent/${N_PW}`, rule: 'named', count: 1 }])
    checkReplacements(out)
  })

  it('a container is forced whole, object and array; other types are untouched', () => {
    const obj = named(N_SCRT, { a: W, b: { c: [W, 5] }, n: 1, t: true, z: null, e: '' })
    expect(obj.data).toEqual({ parent: { [N_SCRT]: { a: M_NAMED, b: { c: [M_NAMED, 5] }, n: 1, t: true, z: null, e: '' } } })
    expect(fields(obj)).toEqual([`/parent/${N_SCRT}/a`, `/parent/${N_SCRT}/b/c/0`])
    expect(obj.hits.every((h) => h.rule === 'named' && h.count === 1)).toBe(true)
    checkReplacements(obj)
    const arr = named(N_TKN, [W, [W, 'x'], 7])
    expect(arr.data).toEqual({ parent: { [N_TKN]: [M_NAMED, [M_NAMED, M_NAMED], 7] } })
    expect(arr.replacements).toHaveLength(3)
    checkReplacements(arr)
  })

  it('numbers, booleans, null and the empty string under a name are untouched', () => {
    for (const v of [5, true, false, null, '']) {
      const data = { parent: { [N_PW]: v } }
      const out = run('scanner', data, { denylist: [] })
      expect(out.data).toBe(data)
      expect(out.hits).toEqual([])
    }
  })

  it('the [name, value] pair and the { name, value } object in an array', () => {
    const pair = run('scanner', { rows: [[N_PW, W], ['accept', W]] }, { denylist: [] })
    expect(pair.data).toEqual({ rows: [[N_PW, M_NAMED], ['accept', W]] })
    expect(fields(pair)).toEqual(['/rows/0/1'])
    checkReplacements(pair)
    const obj = run('scanner', { rows: [{ name: N_TKN, value: W }, { name: 'accept', value: W }] }, { denylist: [] })
    expect(obj.data).toEqual({ rows: [{ name: N_TKN, value: M_NAMED }, { name: 'accept', value: W }] })
    expect(obj.hits).toEqual([{ field: '/rows/0/value', rule: 'named', count: 1 }])
    checkReplacements(obj)
  })

  it('a header name inside a named container stays named; a named name inside a header container stays the header rule', () => {
    const inner = run('scanner', { [N_PW]: { Authorization: W, accept: W } }, { denylist: [] })
    expect(inner.data).toEqual({ [N_PW]: { Authorization: M_NAMED, accept: M_NAMED } })
    expect(inner.hits.map((h) => h.rule)).toEqual(['named', 'named'])
    const outer = run('scanner', { Authorization: { [N_PW]: W, accept: W } }, { denylist: [] })
    expect(outer.data).toEqual({ Authorization: { [N_PW]: '[REDACTED:header]', accept: '[REDACTED:header]' } })
    expect(outer.hits.map((h) => h.rule)).toEqual(['header', 'header'])
    checkReplacements(inner)
    checkReplacements(outer)
  })
})

describe('redactForDelivery: the root exemption (slice R1b-2 item B)', () => {
  it('a root session_id keeps its text', () => {
    const data = { [K_SID]: W, title: 't' }
    const out = run('agent', data, { denylist: [] })
    expect(out.data).toBe(data)
    expect(out.replacements).toEqual([])
    expect(out.hits).toEqual([])
  })

  it('the text rules still read it: a denylist literal in it is replaced, and only that', () => {
    const out = run('agent', { [K_SID]: `s-${C1}-x` })
    expect(out.data).toEqual({ [K_SID]: 's-[REDACTED:denylist]-x' })
    expect(out.hits).toEqual([{ field: `/${K_SID}`, rule: 'denylist', count: 1 }])
    checkReplacements(out)
  })

  it('the same key one level down is named', () => {
    const out = run('agent', { x: { [K_SID]: W } }, { denylist: [] })
    expect(out.data).toEqual({ x: { [K_SID]: M_NAMED } })
    expect(out.hits).toEqual([{ field: `/x/${K_SID}`, rule: 'named', count: 1 }])
    checkReplacements(out)
  })

  it('no root key of any example row is read as a secret name', () => {
    let probes = 0
    for (const ex of EXAMPLES) {
      const data = ex.row.data as Record<string, unknown>
      for (const key of Object.keys(data)) {
        const probe: Record<string, unknown> = typeof data.subtype === 'string' ? { subtype: data.subtype } : {}
        probe[key] = key === 'subtype' ? data.subtype : W
        const out = redactForDelivery({ agentType: ex.row.agentType, data: probe }, policyOf([], []))
        expect({ example: ex.id, key, rules: out.hits.map((h) => h.rule).filter((r) => r === 'named') }).toEqual({ example: ex.id, key, rules: [] })
        probes++
      }
    }
    expect(probes).toBeGreaterThan(50)
  })
})

/** The eight inputs of round 2 item 2, as `[input, expected]`. Where the value
 *  runs to the line end, what follows the colon goes with it. */
function assignForms(v: string, m: string): Array<[string, string]> {
  return [
    [`x{${eq(N_PWD, v)}`, `x{${eq(N_PWD, m)}`],
    [`x(${colon(N_PWD, v)}`, `x(${colon(N_PWD, m)}`],
    [`x|${eq(N_PWD, v)}`, `x|${eq(N_PWD, m)}`],
    [`x:${eq(N_PWD, v)}`, `x:${eq(N_PWD, m)}`],
    [`{${colon(N_PWD, `${v}}`)}`, `{${colon(N_PWD, m)}`],
    [`$${eq(N_PWD, v)}`, `$${eq(N_PWD, m)}`],
    [`**${N_PWD}:** ${v}`, `**${N_PWD}:${m}`],
    [`C:${BS}dir${BS}${eq(N_PWD, v)}`, `C:${BS}dir${BS}${eq(N_PWD, m)}`]
  ]
}

describe('redactForDelivery: name=value inside text (slice R1b-2 item C)', () => {
  it('the value goes, the name and the text around stay', () => {
    expectText(eq(N_PWD, W), eq(N_PWD, M_NAMED), ['namedx1'])
    expectText(`run ${eq(N_PWD, W)}`, `run ${eq(N_PWD, M_NAMED)}`, ['namedx1'])
  })

  it('a name is found at the start, after a space, a quote, ?, & and ;', () => {
    for (const lead of ['', ' ', '"', "'", '/a?', 'a=1&', 'a=1;', '\n']) {
      expectText(`${lead}${eq(N_PWD, W)}`, `${lead}${eq(N_PWD, M_NAMED)}`, ['namedx1'])
    }
  })

  it('a name inside a longer run of name characters is not a name', () => {
    for (const lead of ['x', '9']) expectUntouched(`${lead}${eq(N_PWD, W)}`)
  })

  // Round 2 item 2: a name starts after any character that is not a name
  // character; after `/`, a comma and `(` it used to be left alone.
  it('a name after any character that is not a name character is found', () => {
    for (const lead of ['/', ',', '(']) expectText(`${lead}${eq(N_PWD, W)}`, `${lead}${eq(N_PWD, M_NAMED)}`, ['namedx1'])
  })

  it('the eight forms that the old start guard let through', () => {
    for (const [input, expected] of assignForms(W, M_NAMED)) expectText(input, expected, ['namedx1'])
  })

  it('a name after a two-character backslash-n, backslash-r or backslash-t is found; after a backslash and another letter it is one run', () => {
    for (const esc of [NL, `${BS}r`, TAB]) expectText(`a${esc}${eq(N_PWD, W)}`, `a${esc}${eq(N_PWD, M_NAMED)}`, ['namedx1'])
    // `\x` is not an escape of the list, so the run is `x` + the name: one
    // name that is not secret, left alone (the same as a letter before the name).
    expectUntouched(`${BS}x${eq(N_PWD, W)}`)
  })

  it('an unquoted value stops at each of the nine stops', () => {
    for (const stop of ['&', ';', '#', ' ', '\t', '"', "'", '<', '>', '\n']) {
      expectText(`${eq(N_PWD, W)}${stop}${NONSTOP}`, `${eq(N_PWD, M_NAMED)}${stop}${NONSTOP}`, ['namedx1'])
    }
    expectText(eq(N_PWD, W), eq(N_PWD, M_NAMED), ['namedx1'])
  })

  it('the backslashes in front of a stopping quote are not part of the value', () => {
    expectText(`${eq(N_PWD, W)}${BS}"${NONSTOP}`, `${eq(N_PWD, M_NAMED)}${BS}"${NONSTOP}`, ['namedx1'])
  })

  it('a quoted value: content only, with spaces, single and double quotes', () => {
    for (const q of ['"', "'"]) {
      expectText(`${eq(N_PWD, `${q}${W} two words${q}`)} ${NONSTOP}`, `${eq(N_PWD, `${q}${M_NAMED}${q}`)} ${NONSTOP}`, ['namedx1'])
    }
  })

  it('a quoted value inside JSON-escaped text: the outer text stays valid', () => {
    const inner = (v: string): string => `${BS}"${v}${BS}"`
    const input = `{"cmd":"${eq(N_PWD, inner(`${W} b`))} x"}`
    const out = text(input)
    expect(cmdOf(out)).toBe(`{"cmd":"${eq(N_PWD, inner(M_NAMED))} x"}`)
    expect(() => JSON.parse(cmdOf(out))).not.toThrow()
    expect(rulesOf(out)).toEqual(['namedx1'])
    checkReplacements(out)
  })

  it('an escaped quote inside a quoted value does not close it', () => {
    expectText(eq(N_PWD, `"a${BS}"b ${W}"`), eq(N_PWD, `"${M_NAMED}"`), ['namedx1'])
  })

  it('name = value with spaces is this syntax (an INI or credentials file, as `aws configure` writes one); == is not; an empty value makes no span', () => {
    expectText(`${N_PWD} = ${W}`, `${N_PWD} = [REDACTED:named]`, ['namedx1'])
    expectText(`${N_PWD}\t=\t${W} tail`, `${N_PWD}\t=\t[REDACTED:named] tail`, ['namedx1'])
    expectUntouched(`${N_PWD} == ${W}`)
    expectUntouched(`${eq(N_PWD, '')} ${NONSTOP}`)
    expectUntouched(eq(N_PWD, ''))
  })

  it('a name after a two-character backslash-n is found', () => {
    expectText(`a${NL}${eq(N_PWD, W)}`, `a${NL}${eq(N_PWD, M_NAMED)}`, ['namedx1'])
  })

  it('a name that is not secret does not hide a later one in its value', () => {
    expectText(`a=1 ${eq(N_PWD, W)}`, `a=1 ${eq(N_PWD, M_NAMED)}`, ['namedx1'])
    expectText(`a=b&${eq(N_PWD, W)}&c=${NONSTOP}`, `a=b&${eq(N_PWD, M_NAMED)}&c=${NONSTOP}`, ['namedx1'])
  })
})

describe('redactForDelivery: name: value inside text (slice R1b-2 item C)', () => {
  it('to the end of the line; the next line stays', () => {
    expectText(`${colon(N_PWD, `${W} two words`)}\n${NONSTOP}`, `${colon(N_PWD, M_NAMED)}\n${NONSTOP}`, ['namedx1'])
  })

  it('\\r\\n ends the value too', () => {
    expectText(`${colon(N_PWD, W)}\r\n${NONSTOP}: x`, `${colon(N_PWD, M_NAMED)}\r\n${NONSTOP}: x`, ['namedx1'])
  })

  it('a value that starts with a quote: its content only', () => {
    expectText(`${colon(N_PWD, `"${W} b"`)} ${NONSTOP}`, `${colon(N_PWD, `"${M_NAMED}"`)} ${NONSTOP}`, ['namedx1'])
  })

  it('a name directly after a quote (a -H argument): to the closing quote, the rest stays', () => {
    expectText(`${PROG_CURL} -H "${colon(N_PWD, `${W} two`)}" https://example.test/`, `${PROG_CURL} -H "${colon(N_PWD, M_NAMED)}" https://example.test/`, ['namedx1'])
    expectText(`${PROG_CURL} -H '${colon(N_PWD, W)}' -v`, `${PROG_CURL} -H '${colon(N_PWD, M_NAMED)}' -v`, ['namedx1'])
  })

  it('spaces and tabs around the colon', () => {
    expectText(`${N_PWD} :   ${W}`, `${N_PWD} :   ${M_NAMED}`, ['namedx1'])
    expectText(`${N_PWD}\t:\t${W}`, `${N_PWD}\t:\t${M_NAMED}`, ['namedx1'])
  })

  it('an empty value, and a name whose quote is the closing one, make no span', () => {
    expectUntouched(`${colon(N_PWD, '', '')}\n${NONSTOP}`)
    expectUntouched(`${PROG_CURL} -H "${colon(N_PWD, '', '')}" x`)
  })
})

describe('redactForDelivery: "name": "value" inside text (slice R1b-2 item D)', () => {
  it('at escaping levels 0, 1 and 2', () => {
    for (const level of [0, 1, 2]) {
      expectText(keyed(N_PW, W, level), keyed(N_PW, M_NAMED, level), ['namedx1'])
    }
  })

  it('level 1 is valid JSON text after the replacement', () => {
    const out = text(JSON.stringify({ body: JSON.stringify({ [N_PW]: W }) }))
    expect(cmdOf(out)).toBe(JSON.stringify({ body: JSON.stringify({ [N_PW]: M_NAMED }) }))
    expect(() => JSON.parse(cmdOf(out))).not.toThrow()
    expect(rulesOf(out)).toEqual(['namedx1'])
    checkReplacements(out)
  })

  it('single quotes (a Python dict)', () => {
    expectText(keyed(N_PW, W, 0, "'"), keyed(N_PW, M_NAMED, 0, "'"), ['namedx1'])
  })

  it('an escaped quote inside the value does not close it', () => {
    expectText(keyed(N_PW, `a${BS}"b ${W}`), keyed(N_PW, M_NAMED), ['namedx1'])
  })

  it('a number, a boolean, null, an object and an array are left as they are', () => {
    for (const v of [5, true, null, { a: W }, [W]]) {
      const input = JSON.stringify({ [N_PW]: v })
      expectUntouched(input)
    }
  })

  it('a secret key inside an object value is found', () => {
    expectText(JSON.stringify({ [N_PW]: { [N_TKN]: W, a: W } }), JSON.stringify({ [N_PW]: { [N_TKN]: M_NAMED, a: W } }), ['namedx1'])
  })

  it('a key that is not secret, whose string value holds JSON with a secret key', () => {
    expectText(
      JSON.stringify({ body: JSON.stringify({ [N_PW]: W }), other: 1 }),
      JSON.stringify({ body: JSON.stringify({ [N_PW]: M_NAMED }), other: 1 }),
      ['namedx1']
    )
  })

  it('quotes at different escaping levels do not count', () => {
    expectUntouched(`{"${N_PW}${BS}": "${W}"}`)
    expectUntouched(`{"${N_PW}": ${BS}"${W}"}`)
  })

  it('truncated text with no closing quote: to the end of the leaf', () => {
    expectText(`{"${N_PW}": "${W}`, `{"${N_PW}": "${M_NAMED}`, ['namedx1'])
  })
})

describe('redactForDelivery: header names in the three syntaxes (slice R1b-2 item C, D)', () => {
  it('Cookie gives cookie and an X-…-Key name gives header, in name=value and as a quoted key', () => {
    expectText(eq(COOKIE, W), eq(COOKIE, '[REDACTED:cookie]'), ['cookiex1'])
    expectText(eq(H_API, W), eq(H_API, '[REDACTED:header]'), ['headerx1'])
    expectText(keyed(COOKIE, W), keyed(COOKIE, '[REDACTED:cookie]'), ['cookiex1'])
    expectText(keyed(H_API, W), keyed(H_API, '[REDACTED:header]'), ['headerx1'])
    expectText(keyed(H_API, W, 1), keyed(H_API, '[REDACTED:header]', 1), ['headerx1'])
  })
})

describe('redactForDelivery: hex-key (slice R1b-2 item E)', () => {
  it('32 hex characters with a key word before them on the line', () => {
    expectText(`use ${KW_KEY} ${HEX32} end`, `use ${KW_KEY} [REDACTED:hex-key] end`, ['hex-keyx1'])
    expectText(`${KW_TKN} ${HEX40}`, `${KW_TKN} [REDACTED:hex-key]`, ['hex-keyx1'])
  })

  it('31 characters are not a run', () => {
    expectUntouched(`${KW_KEY} ${HEX32.slice(1)}`)
  })

  it('the window is 64 characters: a key word that starts 64 before counts, 65 before does not', () => {
    expectText(`${KW_KEY}${' '.repeat(61)}${HEX32}`, `${KW_KEY}${' '.repeat(61)}[REDACTED:hex-key]`, ['hex-keyx1'])
    expectUntouched(`${KW_KEY}${' '.repeat(62)}${HEX32}`)
  })

  it('a key word on the previous line does not count', () => {
    expectUntouched(`${KW_KEY}\n${HEX32}`)
    expectUntouched(`${KW_KEY}\r${HEX32}`)
  })

  it('a hash, with no key word, is evidence', () => {
    expectUntouched(`sha256 ${HEX32}`)
    expectUntouched(`md5 ${HEX32}`)
    expectUntouched(`checksum ${HEX40}`)
  })

  it('a letter or digit right before or after the run: not a run', () => {
    expectUntouched(`${KW_KEY} g${HEX32}`)
    expectUntouched(`${KW_KEY} ${HEX32}g`)
    expectUntouched(`${KW_KEY} x${HEX32}z`)
  })

  it('keys is not key, and a key word inside a longer word is not one', () => {
    expectUntouched(`${KW_KEY}s ${HEX32}`)
    expectUntouched(`monkey ${HEX32}`)
  })

  it('upper-case hex and an upper-case key word', () => {
    expectText(`${KW_KEY.toUpperCase()} ${HEX32.toUpperCase()}`, `${KW_KEY.toUpperCase()} [REDACTED:hex-key]`, ['hex-keyx1'])
  })
})

describe('redactForDelivery: the operator identifiers, T050 I8 at engine level (slice R1b-2 item F)', () => {
  const HOME = ['', 'home', 'cnry9-opr'].join('/')
  const HOME_WIN = ['C:', 'Users', 'cnry9opr'].join(BS)
  const USER = 'cnry9usr'
  const HOST = 'cnry9-host'
  const pii = { home: HOME, user: USER, host: HOST }
  const level1 = (v: string): string => JSON.stringify(v).slice(1, -1)

  it('a home path, a user name and a host name are replaced', () => {
    expectText(`cd ${HOME}/work`, 'cd [REDACTED:pii]/work', ['piix1'], { pii })
    expectText(`owner ${USER} ok`, 'owner [REDACTED:pii] ok', ['piix1'], { pii })
    expectText(`ssh ${HOST} now`, 'ssh [REDACTED:pii] now', ['piix1'], { pii })
  })

  it('also inside JSON-escaped text: a Windows home with backslashes at level 1', () => {
    const winPii = { home: HOME_WIN, user: USER, host: HOST }
    expectText(level1(`open ${HOME_WIN}${BS}file`), level1(`open [REDACTED:pii]${BS}file`), ['piix1'], { pii: winPii })
  })

  it('a home followed by a letter is a different folder; a user name of 2 characters is not a rule', () => {
    expectText(`${HOME}x`, `${HOME}x`, [], { pii: { home: HOME } })
    expectText('ab cd ab', 'ab cd ab', [], { pii: { user: 'ab' } })
  })

  it('without pii nothing is replaced', () => {
    expectText(`${HOME} ${USER} ${HOST}`, `${HOME} ${USER} ${HOST}`, [])
  })

  it('with only host given, the machine running the engine is not asked', () => {
    const input = `${os.homedir()} ${os.userInfo().username} ${HOST}`
    expectText(input, `${os.homedir()} ${os.userInfo().username} [REDACTED:pii]`, ['piix1'], { pii: { host: HOST } })
  })
})

describe('redactForDelivery: the tie order (slice R1b-2 item H)', () => {
  it('--<flag>=<value> stays password-flag', () => {
    expectText(`tool ${FLAG_PW}=${W}`, `tool ${FLAG_PW}=[REDACTED:password-flag]`, ['password-flagx1'])
  })

  it('a named value that is also an issuer token shape reads named', () => {
    expectText(eq(N_PWD, `${GH_PREFIX}${'a1'.repeat(18)}`), eq(N_PWD, M_NAMED), ['namedx1'])
  })

  it('a denylist literal at a named value\'s start reads denylist, and the whole value goes', () => {
    expectText(`${eq(N_PWD, `${C1}more`)} ${NONSTOP}`, `${eq(N_PWD, '[REDACTED:denylist]')} ${NONSTOP}`, ['denylistx1'], { denylist: [C1] })
  })
})

/** The text of a JSON string that holds `t`, `level` times over. */
function escaped(t: string, level: number): string {
  let out = t
  for (let i = 0; i < level; i++) out = JSON.stringify(out).slice(1, -1)
  return out
}

describe('redactForDelivery: a span that is already a marker is not a replacement (slice R1b-2 item G)', () => {
  const policyInput = { denylist: [C1], lootValues: [], pii: { home: '/home/cnry9-opr', user: 'cnry9usr', host: 'cnry9-host' } }
  const INPUTS: Array<[string, string]> = [
    ['name=value', eq(N_PWD, W)],
    ['name=value, quoted', eq(N_PWD, `"${W} b"`)],
    ['name: value', colon(N_PWD, W)],
    ['name: value in a -H argument', `${PROG_CURL} -H "${colon(N_PWD, W)}" x`],
    ['keyed, level 0', keyed(N_PW, W, 0)],
    ['keyed, level 1', keyed(N_PW, W, 1)],
    ['keyed, level 2', keyed(N_PW, W, 2)],
    ['keyed, single quotes', keyed(N_PW, W, 0, "'")],
    ['a header name in name=value', eq(COOKIE, W)],
    ['a header name, keyed', keyed(H_API, W)],
    ['hex-key', `${KW_KEY} ${HEX32}`],
    ['pii', 'cd /home/cnry9-opr/x on cnry9-host'],
    ['a cookie header line with a denylist literal', `${COOKIE}: ${C1}`],
    ['a named value that starts with a denylist literal', eq(N_PWD, `${C1}more`)],
    ['a name right before a replaced literal', `${nm('auth', 'orization')}${C1}`],
    ['a header line', hdrLines(W)],
    ['a bearer value', `${BEARER} ${W}`],
    ['a short value at level 1', escaped(`"${N_PW}:${SHORT}"`, 1)],
    ['a quoted key with a space', keyed(`Client ${N_PW}`, W)],
    ...assignForms(W, M_NAMED).map(([input], i): [string, string] => [`round 2 form ${i + 1}`, input])
  ]
  for (const [label, input] of INPUTS) {
    it(`a second run on the output of ${label} changes nothing`, () => {
      const policy = deliveryRedactionPolicy(policyInput)
      const first = redactForDelivery({ agentType: 'shell', data: { command: input } }, policy)
      expect(first.replacements.length, `${label}: the first run replaces something`).toBe(1)
      const second = redactForDelivery({ agentType: 'shell', data: first.data }, policy)
      expect({ label, replacements: second.replacements, hits: second.hits }).toEqual({ label, replacements: [], hits: [] })
      expect(second.data).toBe(first.data)
    })
  }
})

describe('redactForDelivery: policyVersion and pii (slice R1b-2 item H)', () => {
  it('does not depend on the operator identifiers, or on there being any', () => {
    const none = policyOf().policyVersion
    const some = deliveryRedactionPolicy({ denylist: [C1], lootValues: [], pii: { home: '/home/cnry9-opr', user: 'cnry9usr', host: 'cnry9-host' } })
    const other = deliveryRedactionPolicy({ denylist: [], lootValues: [], pii: { home: 'C:\\Users\\x', host: 'h' } })
    expect(some.policyVersion).toBe(none)
    expect(other.policyVersion).toBe(none)
  })
})

describe('redactForDelivery round 2, item 1: the name rule where a name is introduced', () => {
  it('a root session_id that holds an array: the elements are left to the text rules', () => {
    const data = { [K_SID]: [W, W] }
    const out = run('agent', data, { denylist: [] })
    expect(out.data).toBe(data)
    expect(out.hits).toEqual([])
  })

  it('a root session_id that holds an object: plain members untouched, a secret-named member named', () => {
    const out = run('agent', { [K_SID]: { a: W, [N_PW]: W } }, { denylist: [] })
    expect(out.data).toEqual({ [K_SID]: { a: W, [N_PW]: M_NAMED } })
    expect(out.hits).toEqual([{ field: `/${K_SID}/${N_PW}`, rule: 'named', count: 1 }])
    checkReplacements(out)
  })

  it('a header name over an array of strings replaces every element; a pair in an array in a named container is forced', () => {
    const header = run('scanner', { Authorization: [W, W] }, { denylist: [] })
    expect(header.data).toEqual({ Authorization: ['[REDACTED:header]', '[REDACTED:header]'] })
    checkReplacements(header)
    const pairs = run('scanner', { [N_PW]: [['accept', W]] }, { denylist: [] })
    expect(pairs.data).toEqual({ [N_PW]: [[M_NAMED, M_NAMED]] })
    expect(pairs.replacements).toHaveLength(2)
    checkReplacements(pairs)
  })
})

describe('redactForDelivery round 2, item 3: a quoted key may hold any character', () => {
  it('a space, a colon and a slash in the key, at level 0 and level 1', () => {
    for (const key of [`Client ${N_PW}`, `a:${N_PW}`, `a/${N_PW}`]) {
      for (const level of [0, 1]) expectText(keyed(key, W, level), keyed(key, M_NAMED, level), ['namedx1'])
    }
  })

  it('a key that holds the other quote character is not read (a known limit)', () => {
    expectUntouched(`{"x'${N_PW}": "${W}"}`)
  })
})

describe('redactForDelivery round 2, item 4: the [REDACTED skip shields only marker text', () => {
  it('a real value after a marker-looking tail is replaced', () => {
    expectText(`${N_PW}[REDACTED:header]: ${W}`, `${N_PW}[REDACTED:${M_NAMED}`, ['namedx1'])
    expectText(`${N_PW}[REDACTED:header] ${W}`, `${N_PW}[REDACTED:${M_NAMED}`, ['namedx1'])
  })
})

describe('redactForDelivery round 2, item 5: a loot value does not take the backslashes of the quote after it', () => {
  it('level 0, 1 and 2: the closing quote keeps its escape; a second run changes nothing', () => {
    for (const level of [0, 1, 2]) {
      const input = escaped(`"${N_PW}:${W}"`, level)
      const expected = escaped(`"${N_PW}:${M_NAMED}"`, level)
      expectText(input, expected, ['namedx1'])
      const again = text(expected)
      expect({ level, replaced: again.replacements.length }).toEqual({ level, replaced: 0 })
    }
  })

  it('a loot value followed by a plain quote is unchanged from before', () => {
    expectText(`${N_PW}=${W}" ${NONSTOP}`, `${N_PW}=${M_NAMED}" ${NONSTOP}`, ['namedx1'])
  })
})

describe('redactForDelivery round 2, item 7: what the second run does not promise', () => {
  it('a second run may replace more, never less', () => {
    const input = `${N_PW}=p&c=1`
    const first = text(input)
    expect(cmdOf(first)).toBe(`${N_PW}=${M_NAMED}&c=1`)
    const second = redactForDelivery({ agentType: 'shell', data: first.data }, deliveryRedactionPolicy({ denylist: [], lootValues: [] }))
    const out = second.data.command as string
    // The loot shape reads the 16-character marker and what follows as one
    // long value; its span merges with the name span of the same start (named
    // comes first), so the marker of the first run stays and the tail goes.
    expect(out).toBe(`${N_PW}=${M_NAMED}`)
    // Not longer than the first output (it cannot be compared with the input: a marker is 16 characters, the value was 1).
    expect(out.length).toBeLessThanOrEqual(cmdOf(first).length)
    expect(out).toContain(M_NAMED)
    expect(out).not.toContain('c=1')
  })
})

// ── The literal prefilter (Spec 077 slice R2a-2) ────────────────────────────
// The oracle is the same engine with the index switched off.

describe('redactForDelivery: the literal prefilter', () => {
  const GRAM = 6
  const pad = (i: number): string => String(i).padStart(4, '0')
  /** Fillers no test text holds; they bring the literal count over the threshold. */
  const fillers = (n: number): string[] => Array.from({ length: n }, (_, i) => `fillr${pad(i)}zq`)
  /** The smallest literal count that builds an index, found by asking. */
  const threshold = (): number => {
    for (let n = 1; n <= 2000; n++) {
      if (deliveryRedactionPolicy({ denylist: fillers(n), lootValues: [] }).literalIndex !== null) return n
    }
    throw new Error('no index up to 2000 literals')
  }
  const MIN = threshold()

  /** Output of the engine with and without the index, asserted equal. */
  function both(texts: string[], denylist: string[], lootValues: string[] = [], extra = MIN + 2): { data: Record<string, unknown>; hits: RedactionOutcome['hits']; replacements: RedactionOutcome['replacements'] } {
    const policy = deliveryRedactionPolicy({ denylist: [...denylist, ...fillers(extra)], lootValues })
    expect(policy.literalIndex).not.toBeNull()
    const plain = { ...policy, literalIndex: null }
    const data = { subtype: 'command_end', parts: texts }
    const a = redactForDelivery({ agentType: 'shell', data }, policy)
    const b = redactForDelivery({ agentType: 'shell', data }, plain)
    expect(a).toEqual(b)
    return a as never
  }
  const parts = (o: { data: Record<string, unknown> }): unknown => o.data.parts

  it('the threshold is a count in 64..512, and one less builds no index', () => {
    expect(MIN).toBeGreaterThanOrEqual(64)
    expect(MIN).toBeLessThanOrEqual(512)
    expect(deliveryRedactionPolicy({ denylist: fillers(MIN - 1), lootValues: [] }).literalIndex).toBeNull()
    expect(deliveryRedactionPolicy({ denylist: fillers(MIN), lootValues: [] }).literalIndex).not.toBeNull()
    expect(deliveryRedactionPolicy({ denylist: fillers(MIN - 1), lootValues: fillers(MIN + 3).slice(MIN) }).literalIndex).not.toBeNull()
  })

  it('policyVersion does not depend on the number of literals', () => {
    const big = deliveryRedactionPolicy({ denylist: fillers(MIN + 50), lootValues: [] })
    expect(big.literalIndex).not.toBeNull()
    expect(big.policyVersion).toBe('c37a998a1465')
    expect(big.policyVersion).toBe(policyOf().policyVersion)
  })

  it('a literal with no plain run of the gram length is still replaced', () => {
    const lit = 'ab/cd"ef/gh'
    const out = both(['x ab/cd"ef/gh y', 'ab/cd ef/gh'], [lit])
    expect(parts(out)).toEqual(['x [REDACTED:denylist] y', 'ab/cd ef/gh'])
  })

  it('a leaf with the anchor but not the literal is left alone', () => {
    const out = both(['see anchor-longer-run only', 'anchor-longer-run-X'], ['anchor-longer-run-Y'])
    expect(parts(out)).toEqual(['see anchor-longer-run only', 'anchor-longer-run-X'])
    expect(out.replacements).toEqual([])
  })

  it('two literals that overlap merge into one replaced span', () => {
    const out = both(['q abcdefgh-ijklmnop q'], ['abcdefgh-ij'], ['gh-ijklmnop'])
    expect(parts(out)).toEqual(['q [REDACTED:denylist] q'])
    expect(out.hits).toEqual([{ field: '/parts/0', rule: 'denylist', count: 1 }])
  })

  it('a literal that is a prefix of another: both present, the spans merge and the earlier start (the denylist) names the rule', () => {
    const out = both(['one prefixlit-aaaa two prefixlit-aaaa-more three'], ['prefixlit-aaaa'], ['prefixlit-aaaa-more'])
    expect(parts(out)).toEqual(['one [REDACTED:denylist] two [REDACTED:denylist] three'])
    const flipped = both(['one prefixlit-aaaa-more two'], [], ['prefixlit-aaaa-more'])
    expect(parts(flipped)).toEqual(['one [REDACTED:loot] two'])
  })

  it('a literal holding a quote, a backslash and a slash is found raw and at escaping levels 1 to 3', () => {
    const lit = ['longanchor1', '"', 'x', '\\', 'y', '/', 'z'].join('')
    // Level k: the literal escaped k times, the outer quotes of each pass stripped.
    const level = (s: string, k: number): string => {
      let t = s
      for (let i = 0; i < k; i++) t = JSON.stringify(t).slice(1, -1)
      return t
    }
    const texts = [0, 1, 2, 3].map((k) => `pre ${level(lit, k)} post`)
    const out = both(texts, [lit])
    expect(parts(out)).toEqual([0, 1, 2, 3].map((k) => `pre ${level(lit, k)} post`.replace(level(lit, k), '[REDACTED:denylist]')))
    // The same literal with a short run only.
    const short = ['ab', '"', 'c', '\\', 'd', '/', 'e'].join('')
    const out2 = both([0, 1, 2, 3].map((k) => `pre ${level(short, k)} post`), [short])
    expect(parts(out2)).toEqual([0, 1, 2, 3].map((k) => `pre ${level(short, k)} post`.replace(level(short, k), '[REDACTED:denylist]')))
  })

  it('a slash written as backslash-slash (PHP json_encode) still finds a literal whose long run holds the slash', () => {
    const lit = 'segment-one/segment-two'
    const out = both(['x segment-one\\/segment-two y', 'x segment-one\\\\\\/segment-two y', 'x segment-one/segment-two y'], [lit])
    expect(parts(out)).toEqual(['x [REDACTED:denylist] y', 'x [REDACTED:denylist] y', 'x [REDACTED:denylist] y'])
  })

  it('a control, U+007F, U+2028 or a lone surrogate in the middle of a long run of plain characters', () => {
    const level = (t0: string, k: number): string => {
      let t = t0
      for (let i = 0; i < k; i++) t = JSON.stringify(t).slice(1, -1)
      return t
    }
    const make = (mid: string, tag: string): string => `${tag}plainrun${mid}plainrun-end`
    const cases: Array<[string, string]> = [
      ['newline', '\n'], ['tab', '\t'], ['delete', '\u007f'], ['line separator', '\u2028']
    ]
    for (const [name, mid] of cases) {
      const lit = make(mid, name)
      const texts = [0, 1, 2].map((k) => `pre ${level(lit, k)} post`)
      const out = both(texts, [lit])
      expect(parts(out), name).toEqual(texts.map((t, k) => t.replace(level(lit, k), '[REDACTED:denylist]')))
    }
    // A lone surrogate: raw only. At level 1 JSON.stringify writes a \ud800
    // escape, which the literal's pattern does not cover, with or without the index.
    const lone = make(String.fromCharCode(0xd800), 'lone')
    const raw = both([`pre ${lone} post`], [lone])
    expect(parts(raw)).toEqual(['pre [REDACTED:denylist] post'])
    both([`pre ${level(lone, 1)} post`], [lone])
  })

  it('a literal at the very start and the very end of a leaf; a leaf shorter than the gram; a leaf of exactly the gram', () => {
    const lit = 'edge-literal-77'
    const six = 'abcdef'
    const out = both([lit + ' tail', 'head ' + lit, lit, 'abc', six, ''], [lit, 'abcdef'])
    expect(parts(out)).toEqual(['[REDACTED:denylist] tail', 'head [REDACTED:denylist]', '[REDACTED:denylist]', 'abc', '[REDACTED:denylist]', ''])
    expect(six.length).toBe(GRAM)
  })

  it('200 literals that share their first gram: the three present ones are replaced', () => {
    const lits = Array.from({ length: 200 }, (_, i) => `shared-prefix-${pad(i)}`)
    const out = both(['a shared-prefix-0007 b shared-prefix-0101 c shared-prefix-0199 d shared-prefix-0200 e'], lits, [], 0)
    expect(parts(out)).toEqual(['a [REDACTED:denylist] b [REDACTED:denylist] c [REDACTED:denylist] d shared-prefix-0200 e'])
  })

  it('a literal in an astral and a CJK run is found', () => {
    const lit = ['name', '\u{1F600}', '中文', 'tail'].join('')
    const out = both([`x ${lit} y`], [lit])
    expect(parts(out)).toEqual(['x [REDACTED:denylist] y'])
  })
})
