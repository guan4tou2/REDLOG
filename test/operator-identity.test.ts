import { describe, expect, it } from 'vitest'
import { cleanOperatorName, newOperatorIdProblem, operatorIdProblem, operatorNameProblem, OPERATOR_NAME_MAX } from '../src/core/operator-identity'
import { isSafeOperatorId } from '../src/core/signing'
import { validateConfigPatch } from '../src/core/config-patch'

// Synthetic values only.
describe('operator id', () => {
  it('is refused for the same reasons the key file name is', () => {
    const cases: Array<[string, ReturnType<typeof operatorIdProblem>]> = [
      ['', 'empty'], ['x'.repeat(129), 'long'], ['.', 'dots'], ['..', 'dots'],
      ['a/b', 'separator'], ['a\\b', 'separator'], ['a\u0007b', 'control'], ['a\u007fb', 'control'],
      ['a:b', 'windows'], ['a*b', 'windows'], ['a"b', 'windows'], ['op.', 'trailing'], ['op ', 'trailing'],
      ['operator-1', null], ['陳 小明', null], ['x'.repeat(128), null]
    ]
    for (const [id, want] of cases) {
      expect(operatorIdProblem(id), JSON.stringify(id)).toBe(want)
      expect(isSafeOperatorId(id), JSON.stringify(id)).toBe(want === null)
    }
  })
})

describe('operator name', () => {
  it('keeps any letters and refuses controls and text-direction marks', () => {
    for (const ok of ['Operator', '陳小明', 'Ana María', 'x'.repeat(OPERATOR_NAME_MAX), '😀'.repeat(OPERATOR_NAME_MAX), '']) expect(operatorNameProblem(ok), ok).toBeNull()
    expect(operatorNameProblem('x'.repeat(OPERATOR_NAME_MAX + 1))).toBe('long')
    for (const bad of ['a\u0000b', 'a\nb', 'a\u0085b', 'admin\u202e', '\u2066x\u2069', 'a\u200fb']) expect(operatorNameProblem(bad), JSON.stringify(bad)).toBe('control')
  })
})

describe('a config save of the operator', () => {
  const save = (path: string[], value: unknown) => validateConfigPatch({ ops: [{ path, value }] })
  it('is refused with the reason, not dropped, when the id would be refused', () => {
    expect(save(['operator', 'id'], 'a/../b')).toEqual({ ok: false, error: 'operator.id: not a valid operator id (separator)' })
    expect(save(['operator', 'id'], '   ')).toEqual({ ok: false, error: 'operator.id: not a valid operator id (empty)' })
    expect(save(['operator', 'id'], ' op-2 ').ok).toBe(true)
  })
  it('takes a Chinese name and refuses a bidi override', () => {
    expect(save(['operator', 'name'], '陳小明').ok).toBe(true)
    expect(save(['operator', 'name'], 'admin\u202e')).toEqual({ ok: false, error: 'operator.name: not a valid operator name (control)' })
    expect(save(['operator'], { id: 'op-2', name: 'x'.repeat(129) })).toEqual({ ok: false, error: 'operator.name: not a valid operator name (long)' })
  })
})

describe('a new operator id (review of #348)', () => {
  it('refuses a Windows device name in any case, with or without an extension', () => {
    for (const id of ['CON', 'con', 'Prn', 'aux', 'NUL', 'nul.txt', 'COM1', 'com9.key', 'LPT1', 'lpt9.pub']) {
      expect(newOperatorIdProblem(id), id).toBe('device')
    }
    for (const id of ['console', 'com10', 'lpt0', 'nully', 'auxiliary', 'my-con']) expect(newOperatorIdProblem(id), id).toBeNull()
  })

  it('refuses control, text-direction and zero-width characters, so alice and alice+ZWSP cannot both be ids', () => {
    for (const id of ['alice\u200b', 'a\u200cb', 'a\u200db', '\ufeffop', 'a\u202eb', 'a\u2066b', 'a\u061cb', 'a\u0085b']) {
      expect(newOperatorIdProblem(id), JSON.stringify(id)).toBe('invisible')
    }
  })

  it('leaves an id already in use valid, so its key file and signatures still resolve', () => {
    for (const id of ['CON', 'alice\u200b', 'a\u202eb']) expect(isSafeOperatorId(id), JSON.stringify(id)).toBe(true)
  })

  it('is refused by a config save', () => {
    expect(validateConfigPatch({ ops: [{ path: ['operator', 'id'], value: 'NUL' }] })).toEqual({ ok: false, error: 'operator.id: not a valid operator id (device)' })
    expect(validateConfigPatch({ ops: [{ path: ['operator', 'id'], value: 'alice\u200b' }] })).toEqual({ ok: false, error: 'operator.id: not a valid operator id (invisible)' })
  })
})

describe('an operator name (review of #348)', () => {
  it('refuses the Arabic letter mark and the zero-width characters', () => {
    for (const c of ['\u061c', '\u200b', '\u200c', '\u200d', '\ufeff']) {
      expect(operatorNameProblem(`ali${c}ce`), JSON.stringify(c)).toBe('control')
    }
  })

  it('read from a config the page did not write is cleaned, not refused', () => {
    expect(cleanOperatorName('adm\u202ein\u200b\u0007')).toBe('admin')
    expect(cleanOperatorName('陳小明')).toBe('陳小明')
    expect([...cleanOperatorName('名'.repeat(OPERATOR_NAME_MAX + 5))]).toHaveLength(OPERATOR_NAME_MAX)
  })
})
