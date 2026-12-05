import { describe, expect, it } from 'vitest'
import { httpScopeState } from '../src/renderer/src/lib/scope'
const policy = { targets: ['*.example.test'], excludeTargets: ['private.example.test'] }
describe('HTTP scope display and frozen preview', () => {
  it('distinguishes unset, unknown, included and excluded without treating empty as outside', () => {
    expect(httpScopeState('https://a.example.test/', policy)).toBe('in-scope')
    expect(httpScopeState('https://private.example.test/', policy)).toBe('out-of-scope')
    expect(httpScopeState('https://other.test/', policy)).toBe('out-of-scope')
    expect(httpScopeState('broken URL', policy)).toBe('unknown')
    expect(httpScopeState('https://a.example.test/', null)).toBe('unknown')
    expect(httpScopeState('https://other.test/', { targets: [], excludeTargets: [] })).toBe('no-scope')
  })
})
