import { describe, it, expect } from 'vitest'
import { isNewerVersion, isPreRelease } from '../src/core/version-order'

// The update check asks one question: is the published release newer than the
// one running? Candidates (vX.Y.Z-rc.N) made the old answer wrong in one
// direction: it read "rc.1" as two more numbers, so 0.20.0 was not newer than
// 0.20.0-rc.1 and a machine on a candidate was never offered the release.

describe('which release is newer', () => {
  it('orders by the numbers first, with or without the leading v', () => {
    expect(isNewerVersion('0.19.1', '0.19.0')).toBe(true)
    expect(isNewerVersion('v0.20.0', '0.19.9')).toBe(true)
    expect(isNewerVersion('1.0.0', '0.99.99')).toBe(true)
    expect(isNewerVersion('0.19.0', '0.19.0')).toBe(false)
    expect(isNewerVersion('0.19.0', '0.19.1')).toBe(false)
    expect(isNewerVersion('0.10.0', '0.9.0')).toBe(true)
  })

  it('puts a full release after its own candidates', () => {
    expect(isNewerVersion('0.20.0', '0.20.0-rc.1')).toBe(true)
    expect(isNewerVersion('0.20.0-rc.1', '0.20.0')).toBe(false)
  })

  it('puts a candidate after the release before it, and candidates in order', () => {
    expect(isNewerVersion('0.20.0-rc.1', '0.19.0')).toBe(true)
    expect(isNewerVersion('0.19.0', '0.20.0-rc.1')).toBe(false)
    expect(isNewerVersion('0.20.0-rc.2', '0.20.0-rc.1')).toBe(true)
    expect(isNewerVersion('0.20.0-rc.10', '0.20.0-rc.9')).toBe(true)
    expect(isNewerVersion('0.20.0-rc.1', '0.20.0-rc.1')).toBe(false)
    expect(isNewerVersion('0.20.0-rc.1', '0.20.0-beta.3')).toBe(true)
    // A number sorts before a word, and a longer tag after its own prefix.
    expect(isNewerVersion('0.20.0-rc', '0.20.0-1')).toBe(true)
    expect(isNewerVersion('0.20.0-1', '0.20.0-rc')).toBe(false)
    expect(isNewerVersion('0.20.0-rc.1', '0.20.0-rc')).toBe(true)
    expect(isNewerVersion('0.20.0-rc', '0.20.0-rc.1')).toBe(false)
  })

  it('ignores build metadata', () => {
    expect(isNewerVersion('0.20.0+build.7', '0.20.0')).toBe(false)
    expect(isNewerVersion('0.20.1+build.7', '0.20.0')).toBe(true)
  })
})

describe('which versions are candidates', () => {
  it('is true for a version with a pre-release part', () => {
    expect(isPreRelease('0.20.0-rc.1')).toBe(true)
    expect(isPreRelease('v0.20.0-rc.1')).toBe(true)
    expect(isPreRelease('1.0.0-beta')).toBe(true)
  })

  it('is false for a full release, with or without build metadata', () => {
    expect(isPreRelease('0.20.0')).toBe(false)
    expect(isPreRelease('v1.2.3')).toBe(false)
    expect(isPreRelease('1.0.0+build.5')).toBe(false)
  })
})
