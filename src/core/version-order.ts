// Is release `a` newer than release `b`? Both are `X.Y.Z`, with an optional
// leading `v` and an optional pre-release tag (`0.20.0-rc.1`).
//
// The numbers decide first. Between two versions with the same numbers, the
// one without a pre-release tag is the newer: 0.20.0 follows 0.20.0-rc.2. The
// comparison this replaces read the tag's digits as two more numbers, so a
// machine running a candidate was told the full release was not an update.

function parts(version: string): { core: number[]; pre: string[] } {
  const [numbers, ...tag] = version.replace(/^v/, '').split('+')[0].split('-')
  return {
    core: numbers.split('.').map((n) => parseInt(n, 10) || 0),
    pre: tag.length ? tag.join('-').split('.') : []
  }
}

export function isNewerVersion(a: string, b: string): boolean {
  const A = parts(a)
  const B = parts(b)
  for (let i = 0; i < Math.max(A.core.length, B.core.length); i++) {
    const d = (A.core[i] || 0) - (B.core[i] || 0)
    if (d !== 0) return d > 0
  }
  if (!A.pre.length || !B.pre.length) return !A.pre.length && B.pre.length > 0
  for (let i = 0; i < Math.max(A.pre.length, B.pre.length); i++) {
    const x = A.pre[i]
    const y = B.pre[i]
    if (x === undefined || y === undefined) return y === undefined
    if (x === y) continue
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) return Number(x) > Number(y)
    if (nx !== ny) return ny
    return x > y
  }
  return false
}

/** A version with a pre-release part: a candidate (`0.20.0-rc.1`). */
export function isPreRelease(version: string): boolean { return parts(version).pre.length > 0 }
