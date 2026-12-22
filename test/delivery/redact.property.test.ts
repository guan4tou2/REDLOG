// Spec 077 T050/T051, slice R1 — FR-092 at engine level: a value planted in any
// string leaf outside the never-rewritten table is gone from the delivered row.
//
// The test keeps its own model of the table and of the header-name rule, written
// from the spec (S46 points 2 and 3), so it does not ask the engine what it
// should do. Plants are checked on the LEAVES of the output: for a canary with a
// quote in it, `JSON.stringify(data)` never holds the plain form, so a check on
// the serialised row would pass on a leak.

import { createHash } from 'crypto'
import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { deliveryRedactionPolicy, redactForDelivery, type RedactionOutcome } from '../../src/core/delivery/redact'
import { EXAMPLES } from '../kinds/examples'

const SEED = 20261206
const RUNS = 300

// ── The test's own model of the spec ────────────────────────────────────────

type Obj = Record<string, unknown>
interface Leaf { parent: Obj | unknown[]; key: string; text: string; name: string | undefined; exempt: boolean; path: string[]; headered: boolean }
interface Model { leaves: Leaf[]; objects: Array<{ obj: Obj; exempt: boolean }> }

const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)

// Slice R1b-2: a name that the secret-name test reads is replaced whole too, so
// the model calls it named. Written from the spec (item A), with a different
// split than the engine's: a space is put at each case change, then the name is
// split at everything that is not a letter or digit.
const CONTAINED = ['password', 'passwd', 'passphrase', 'secret', 'credential', 'apikey', 'accesskey', 'privatekey', 'sessionid', 'sessid']
const WORDS = ['pass', 'pwd', 'token', 'jwt', 'auth', 'authorization', 'signature', 'sig', 'session', 'sid', 'pin', 'otp']
function secretName(name: string): boolean {
  const squashed = name.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (CONTAINED.some((w) => squashed.includes(w))) return true
  const spaced = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
  return spaced.split(/[^A-Za-z0-9]+/).some((w) => WORDS.includes(w.toLowerCase()))
}

function headerNamed(name: string | undefined): boolean {
  if (name === undefined) return false
  const n = name.toLowerCase()
  return ['authorization', 'proxy-authorization', 'cookie', 'set-cookie'].includes(n) || /^x-.+-(key|token)$/.test(n) || secretName(name)
}

/** `headered`: some name on the way down (the leaf's own, or an ancestor's) is a
 *  header name, so the leaf is replaced whole. */
function model(agentType: string, data: Obj): Model {
  const leaves: Leaf[] = []
  const objects: Model['objects'] = []
  const go = (node: unknown, name: string | undefined, inArray: boolean, exempt: boolean, path: string[], exemptMembers: string[], headered: boolean): void => {
    if (Array.isArray(node)) {
      const pair = node.length === 2 && inArray && typeof node[0] === 'string'
      node.forEach((child, i) => {
        const childName = pair && i === 1 ? (node[0] as string) : name
        visit(node, String(i), child, childName, true, exempt, path, [], headered)
      })
    } else if (isObj(node)) {
      objects.push({ obj: node, exempt })
      const harName = inArray && typeof node.name === 'string' ? node.name : undefined
      for (const k of Object.keys(node)) visit(node, k, node[k], k === 'value' && harName !== undefined ? harName : k, false, exempt, path, exemptMembers, headered)
    }
  }
  // (The root key `session_id` is not read by the name rule, slice R1b-2.)
  const visit = (parent: Obj | unknown[], key: string, child: unknown, name: string | undefined, inArray: boolean, exempt: boolean, path: string[], exemptMembers: string[], headered: boolean): void => {
    const here = [...path, key]
    const h = headered || headerNamed(name)
    if (typeof child === 'string') {
      leaves.push({ parent, key, text: child, name, exempt: exempt || exemptMembers.includes(key), path: here, headered: h })
    } else go(child, name, inArray, exempt, here, [], h)
  }
  objects.push({ obj: data, exempt: false })
  const isMark = agentType === 'system' && data.subtype === 'delivery_mark'
  for (const k of Object.keys(data)) {
    const v = data[k]
    if (['_ingest', '_raw', '_clock_anomaly', '_source_time_rejected', '_causes', 'redactions'].includes(k) || (isMark && k === 'selector')) {
      if (typeof v === 'string') leaves.push({ parent: data, key: k, text: v, name: k, exempt: true, path: [k], headered: false })
      else go(v, undefined, false, true, [k], [], false)
    } else if ((k === 'subtype' || k === 'markerId') && typeof v === 'string') {
      leaves.push({ parent: data, key: k, text: v, name: k, exempt: true, path: [k], headered: false })
    } else if (k.endsWith('_ref') && isObj(v)) {
      go(v, k, false, false, [k], ['file', 'sha256', 'encoding'], headerNamed(k))
    } else visit(data, k, v, k === 'session_id' ? undefined : k, false, false, [], [], false)
  }
  return { leaves, objects }
}

const pointer = (path: string[]): string => path.map((s) => '/' + s.replace(/~/g, '~0').replace(/\//g, '~1')).join('')

function resolve(data: unknown, ptr: string): unknown {
  let cur: unknown = data
  if (ptr === '') return cur
  for (const raw of ptr.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~')
    if (cur === null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[key]
  }
  return cur
}

/** A structure with every string reduced to 's', top-level `redactions` removed. */
function shape(v: unknown, root = false): unknown {
  if (typeof v === 'string') return 's'
  if (Array.isArray(v)) return v.map((x) => shape(x))
  if (isObj(v)) return Object.keys(v).filter((k) => !(root && k === 'redactions')).map((k) => [k, shape(v[k])])
  return v
}

// ── Generators ──────────────────────────────────────────────────────────────

const KEYS = ['/', '~', '.', 'a.b', 'Authorization', 'Cookie', 'Set-Cookie', 'X-Api-Key', 'x-auth-token', 'x-request-id',
  'subtype', 'markerId', '_causes', '_raw', '_ingest', 'redactions', 'selector', 'body_ref', 'file', 'sha256', 'encoding', 'k']
const keyArb = fc.oneof(fc.constantFrom(...KEYS), fc.string({ maxLength: 6 }))
const HEADER_NAMES = ['Authorization', 'Cookie', 'Set-Cookie', 'X-Api-Key', 'x-auth-token', 'accept']
const leafArb = fc.oneof(fc.string({ maxLength: 24 }), fc.constant(''), fc.integer(), fc.boolean(), fc.constant(null))

const { value: valueArb } = fc.letrec((tie) => ({
  value: fc.oneof(
    { maxDepth: 4, depthSize: 'small' },
    leafArb,
    fc.array(tie('value'), { maxLength: 3 }),
    fc.array(fc.tuple(fc.constantFrom('Authorization', 'Cookie', 'X-Api-Key', 'accept'), fc.string({ maxLength: 10 })), { maxLength: 2 }),
    fc.array(fc.tuple(fc.constantFrom(...HEADER_NAMES), tie('value')), { maxLength: 2 }).map((ps) => ps.map(([k, v]) => [k, v])),
    fc.array(fc.record({ name: fc.constantFrom(...HEADER_NAMES), value: tie('value') }), { maxLength: 2 }),
    fc.array(fc.record({ name: fc.constantFrom(...HEADER_NAMES), value: tie('value'), extra: fc.string({ maxLength: 5 }) }), { maxLength: 2 }),
    fc.tuple(fc.constantFrom(...HEADER_NAMES), fc.string({ maxLength: 8 }), fc.string({ maxLength: 8 })).map(([a, b, c]) => [[a, b, c]]),
    fc.dictionary(fc.constantFrom('Authorization', 'Cookie', 'x-api-key'), fc.constant(''), { maxKeys: 2 }),
    fc.dictionary(keyArb, tie('value'), { maxKeys: 4 })
  )
}))

const generatedRow = fc.tuple(
  fc.constantFrom('shell', 'marker', 'system', 'scanner', 'agent'),
  fc.dictionary(keyArb, valueArb, { maxKeys: 5 }),
  fc.boolean()
).map(([agentType, data, asMark]): { agentType: string; data: Obj } => {
  if (asMark && agentType === 'system') data.subtype = 'delivery_mark'
  return { agentType, data }
})

const exampleRow = fc.constantFrom(...EXAMPLES).map((e): { agentType: string; data: Obj } => ({ agentType: e.row.agentType, data: structuredClone(e.row.data) as Obj }))
const rowArb = fc.oneof(exampleRow, generatedRow)

/** Canary i is `cnry<i>-…`: the digit and hyphen keep it out of `[REDACTED:…]`, and
 *  no canary can sit inside another. */
const canaryPartsArb = fc.array(
  fc.tuple(
    fc.array(fc.constantFrom(...'abcdefghij'), { minLength: 2, maxLength: 6 }).map((a) => a.join('')),
    fc.constantFrom('', '"', '\\'),
    fc.integer({ min: 1000, max: 9999 }),
    fc.boolean()
  ),
  { minLength: 1, maxLength: 4 }
).map((parts) => parts.map(([letters, special, num, asLoot], i) => ({ value: `cnry${i}-${letters}${special}${letters}-${num}`, asLoot })))

interface Plant { c: number; pick: number; frac: number; member: boolean; esc: number }
const plantArb = fc.record({ c: fc.nat(3), esc: fc.nat(2), pick: fc.nat(1_000_000), frac: fc.double({ min: 0, max: 1, noNaN: true }), member: fc.boolean() })
const caseArb = fc.record({ row: rowArb, canaries: canaryPartsArb, plants: fc.array(plantArb, { maxLength: 6 }) })

/** Plant each canary into the row: inside a leaf at a random offset, or as a new
 *  member of an object. `target` says where plants may go. Returns the planted
 *  leaves' pointers (a pointer that a later plant changed is still that leaf). */
function plant(row: { agentType: string; data: Obj }, canaries: Array<{ value: string }>, plants: Array<Plant>, exempt: boolean): string[] {
  const planted: string[] = []
  let n = 0
  for (const p of plants) {
    const canary = forms(canaries[p.c % canaries.length].value)[p.esc]
    const m = model(row.agentType, row.data)
    const leaves = m.leaves.filter((l) => l.exempt === exempt && !(exempt && l.path.length === 1 && l.path[0] === 'subtype'))
    const objects = m.objects.filter((o) => o.exempt === exempt)
    if (p.member && objects.length > 0) {
      const o = objects[p.pick % objects.length]
      const key = `planted-${n++}`
      o.obj[key] = canary
      planted.push(findPath(row, o.obj, key))
    } else if (leaves.length > 0) {
      const l = leaves[p.pick % leaves.length]
      const at = Math.floor(p.frac * (l.text.length + 1))
      const text = l.text.slice(0, at) + canary + l.text.slice(at)
      ;(l.parent as Record<string, unknown>)[l.key] = text
      planted.push(pointer(l.path))
    }
  }
  return planted
}

function findPath(row: { agentType: string; data: Obj }, obj: Obj, key: string): string {
  const m = model(row.agentType, row.data)
  const hit = m.leaves.find((l) => l.parent === obj && l.key === key)
  if (!hit) throw new Error('planted member not found')
  return pointer(hit.path)
}

const policyFor = (canaries: Array<{ value: string; asLoot: boolean }>) =>
  deliveryRedactionPolicy({
    denylist: canaries.filter((c) => !c.asLoot).map((c) => c.value),
    lootValues: canaries.filter((c) => c.asLoot).map((c) => c.value)
  })

const forms = (c: string): string[] => {
  const once = JSON.stringify(c).slice(1, -1)
  return [c, once, JSON.stringify(once).slice(1, -1)]
}

const run = (c: { row: { agentType: string; data: Obj }; canaries: Array<{ value: string; asLoot: boolean }>; plants: Array<Plant> }) => {
  const row = { agentType: c.row.agentType, data: structuredClone(c.row.data) as Obj }
  const planted = plant(row, c.canaries, c.plants, false)
  const before = structuredClone(row.data)
  const policy = policyFor(c.canaries)
  const out = redactForDelivery(row, policy)
  return { row, planted, before, policy, out }
}

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')
const OPTS = { numRuns: RUNS, seed: SEED }

describe('redactForDelivery properties (FR-092, engine level)', () => {
  it('1. no leaf of the output holds a canary, plain or JSON-escaped once or twice', async () => {
    await fc.assert(fc.property(caseArb, (c) => {
      const { row, out } = run(c)
      for (const leaf of model(row.agentType, out.data).leaves) {
        if (leaf.exempt) continue
        for (const canary of c.canaries) for (const f of forms(canary.value)) expect(leaf.text.includes(f), `${pointer(leaf.path)} holds ${f}`).toBe(false)
      }
    }), OPTS)
  })

  it('2. replacements are exactly the leaves that changed, each hash and pointer right', async () => {
    await fc.assert(fc.property(caseArb, (c) => {
      const { row, out } = run(c)
      const inLeaves = model(row.agentType, row.data).leaves
      const outLeaves = model(row.agentType, out.data).leaves
      const outByPtr = new Map(outLeaves.map((l) => [pointer(l.path), l.text]))
      const expected = inLeaves
        .filter((l) => !l.exempt && l.text.length > 0)
        .filter((l) => (l.headered && !/^\[REDACTED:(header|cookie)\]$/.test(l.text)) || c.canaries.some((k) => forms(k.value).some((f) => l.text.includes(f))))
        .map((l) => pointer(l.path))
      const changed = inLeaves.filter((l) => !(l.path[0] === 'redactions') && outByPtr.get(pointer(l.path)) !== l.text).map((l) => pointer(l.path))
      expect(out.replacements.map((r) => r.field).sort()).toEqual(expected.sort())
      expect(changed.sort()).toEqual(expected.sort())
      for (const r of out.replacements) {
        const leaf = resolve(out.data, r.field)
        expect(typeof leaf).toBe('string')
        expect(sha(leaf as string)).toBe(r.sha256)
      }
    }), OPTS)
  })

  it('3. nothing is added, removed or reordered except top-level redactions', async () => {
    await fc.assert(fc.property(caseArb, (c) => {
      const { row, out } = run(c)
      if (out.replacements.length === 0) expect(out.data).toBe(row.data)
      else {
        expect('redactions' in out.data).toBe(false)
        expect(shape(out.data, true)).toEqual(shape(row.data, true))
      }
    }), OPTS)
  })

  it('4. every planted leaf has a hit; literal hits cover the planted leaves', async () => {
    await fc.assert(fc.property(caseArb, (c) => {
      const { row, planted, out } = run(c)
      const named = new Map(model(row.agentType, row.data).leaves.map((l) => [pointer(l.path), l.headered]))
      const hitFields = new Set(out.hits.map((h) => h.field))
      for (const p of new Set(planted)) expect(hitFields.has(p), p).toBe(true)
      const literalLeaves = [...new Set(planted)].filter((p) => !named.get(p))
      const literal = out.hits.filter((h) => h.rule === 'denylist' || h.rule === 'loot').reduce((s, h) => s + h.count, 0)
      expect(literal).toBeGreaterThanOrEqual(literalLeaves.length)
    }), OPTS)
  })

  it('5. with nothing planted and no header-named leaf, data comes back as the same object', async () => {
    await fc.assert(fc.property(fc.record({ row: rowArb, canaries: canaryPartsArb }), ({ row, canaries }) => {
      const data = structuredClone(row.data) as Obj
      const m = model(row.agentType, data)
      const wouldChange = m.leaves.some((l) => !l.exempt && l.text.length > 0 && l.headered && !/^\[REDACTED:(header|cookie)\]$/.test(l.text))
      const out = redactForDelivery({ agentType: row.agentType, data }, policyFor(canaries))
      if (!wouldChange) {
        expect(out.data).toBe(data)
        expect(out.replacements).toEqual([])
        expect(out.hits).toEqual([])
      }
    }), OPTS)
  })

  it('6. a second pass changes nothing, and the input is not mutated', async () => {
    await fc.assert(fc.property(caseArb, (c) => {
      const { row, before, policy, out } = run(c)
      expect(row.data).toEqual(before)
      expect(JSON.stringify(row.data)).toBe(JSON.stringify(before))
      const again: RedactionOutcome = redactForDelivery({ agentType: row.agentType, data: out.data }, policy)
      expect(again.replacements).toEqual([])
      expect(again.data).toBe(out.data)
    }), OPTS)
  })

  it('7. a canary planted inside the never-rewritten table stays as planted', async () => {
    await fc.assert(fc.property(caseArb, (c) => {
      const row = { agentType: c.row.agentType, data: structuredClone(c.row.data) as Obj }
      const planted = plant(row, c.canaries, c.plants, true)
      const texts = new Map(planted.map((p) => [p, resolve(row.data, p)]))
      const out = redactForDelivery(row, policyFor(c.canaries))
      for (const [p, text] of texts) {
        if (p.startsWith('/redactions')) continue
        expect(resolve(out.data, p), p).toBe(text)
      }
    }), OPTS)
  })
})

// Spec 077 slice R2a-2: the literal prefilter changes nothing. The oracle is the
// same engine with the index switched off.
describe('redactForDelivery: the literal prefilter is exact (R2a-2)', () => {
  const MIN = ((): number => {
    for (let n = 1; n <= 2000; n++) {
      const probe = Array.from({ length: n }, (_, i) => `fillr${String(i).padStart(4, '0')}zq`)
      if (deliveryRedactionPolicy({ denylist: probe, lootValues: [] }).literalIndex !== null) return n
    }
    throw new Error('no index up to 2000 literals')
  })()

  const ATOMS = ['a', 'b', 'c', 'x', '0', '1', '9', 'dead', 'beef', 'cafe', ' ', '"', '\\', '/', '\n', '\t', '中', '\u{1F600}', '-', '_']
  const tailArb = fc.array(fc.constantFrom(...ATOMS), { minLength: 1, maxLength: 30 }).map((atoms) => atoms.join(''))
  // Half of the literals share one 10-character prefix, so their grams are shifted.
  const literalArb = fc.oneof(
    fc.array(fc.constantFrom(...ATOMS), { minLength: 4, maxLength: 40 }).map((atoms) => atoms.join('').slice(0, 40)),
    tailArb.map((t) => ('sharedpfx1' + t).slice(0, 40))
  ).filter((s) => s.length > 0 && !s.endsWith('\ud83d'))

  const embed = (value: string, level: number, php: boolean): string => {
    let t = value
    for (let i = 0; i < level; i++) t = JSON.stringify(t).slice(1, -1)
    // PHP's json_encode writes every slash as backslash-slash.
    return php ? t.replace(/\//g, '\\/') : t
  }
  const noiseArb = fc.array(fc.constantFrom('alpha ', 'beta', ' ', '"', '\\', '/', 'q1', '\n'), { maxLength: 6 }).map((a) => a.join(''))

  const caseArb = fc.uniqueArray(literalArb, { minLength: MIN + 1, maxLength: 300 }).chain((lits) =>
    fc.record({
      lits: fc.constant(lits),
      toLoot: fc.array(fc.boolean(), { minLength: lits.length, maxLength: lits.length }),
      leaves: fc.array(
        fc.array(fc.record({ noise: noiseArb, pick: fc.nat(lits.length - 1), level: fc.integer({ min: 0, max: 3 }), use: fc.boolean(), php: fc.boolean() }), { minLength: 1, maxLength: 5 })
          .chain((pieces) => noiseArb.map((tail) => pieces.map((p) => p.noise + (p.use ? embed(lits[p.pick], p.level, p.php) : '')).join('') + tail)),
        { minLength: 1, maxLength: 6 }
      ),
      shape: fc.integer({ min: 0, max: 2 })
    })
  )

  it('the engine with the index equals the engine without it, and something is replaced', async () => {
    let replacedRuns = 0
    let indexedRuns = 0
    await fc.assert(fc.property(caseArb, (c) => {
      const denylist = c.lits.filter((_, i) => !c.toLoot[i])
      const lootValues = c.lits.filter((_, i) => c.toLoot[i])
      const policy = deliveryRedactionPolicy({ denylist, lootValues })
      expect(policy.literalIndex).not.toBeNull()
      const plain = { ...policy, literalIndex: null }
      if (policy.literalIndex !== null && policy.literalIndex.always.length * 2 < c.lits.length) indexedRuns++
      const data: Obj = c.shape === 0
        ? { subtype: 'command_end', leaves: c.leaves }
        : c.shape === 1
          ? { subtype: 'command_end', nested: { inner: c.leaves.map((l) => ({ l })) } }
          : { subtype: 'command_end', command: c.leaves[0], rest: [c.leaves.slice(1)] }
      const a = redactForDelivery({ agentType: 'shell', data: structuredClone(data) }, policy)
      const b = redactForDelivery({ agentType: 'shell', data: structuredClone(data) }, plain)
      expect(a).toEqual(b)
      if (a.replacements.length > 0) replacedRuns++
    }), OPTS)
    expect(replacedRuns).toBeGreaterThan(RUNS / 4)
    expect(indexedRuns).toBeGreaterThan(RUNS / 2)
  })
})
