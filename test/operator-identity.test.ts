import { describe, expect, it } from 'vitest'
import { operatorIdProblem, operatorNameProblem, OPERATOR_NAME_MAX } from '../src/core/operator-identity'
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
    for (const bad of ['a\u0000b', 'a\nb', 'a\u0085b', 'admin‮', '⁦x⁩', 'a‏b']) expect(operatorNameProblem(bad), JSON.stringify(bad)).toBe('control')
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
    expect(save(['operator', 'name'], 'admin‮')).toEqual({ ok: false, error: 'operator.name: not a valid operator name (control)' })
    expect(save(['operator'], { id: 'op-2', name: 'x'.repeat(129) })).toEqual({ ok: false, error: 'operator.name: not a valid operator name (long)' })
  })
})
