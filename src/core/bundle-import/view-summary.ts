// C3.2(a) PR B2c: what a bundle view's banner says (#315 "Verdict wording"),
// written once at import into the view's view-complete.json and read back
// when the view opens. The file is RedLog's own, in the private views folder:
// the verdict is the one reached at import, and the banner says so with its
// date. It is not verified again at open.
//
// Every string in it came from the bundle and goes through bundleText when it
// is read back (gap 5).

import fs from 'node:fs'
import path from 'node:path'
import type { BundleVerdict } from '../bundle-verify'
import { bundleOperatorKeys } from '../bundle-verify'
import { WITHHELD_COUNT_KEYS } from '../evidence-rules'
import { keyFingerprint } from '../signer-keys'
import { bundleText } from './sanitize'

/** The most signers or key changes a summary keeps; the rest are counted. */
export const MAX_SUMMARY_ITEMS = 50

export interface ViewSummary {
  /** 1: an import before B2c, which recorded the category and date only. */
  v: 1 | 2
  /** When the import verified the bundle (ms). */
  completedAt: number
  category: BundleVerdict['category']
  /** Each key the bundle carries, fingerprint first, with the operator id
   *  the bundle claims for it. */
  signers: Array<{ fingerprint: string; operatorId: string }>
  signersMore: number
  /** Key changes the old key did not endorse (keyChangeUnendorsed). */
  keyChanges: Array<{ operatorId: string; previous: string | null; next: string; endorsed: boolean }>
  keyChangesMore: number
  rows: number
  stubs: number
  /** Rows the manifest's `withheld.logged` declares withheld from the logged
   *  tier, all four reasons together. They leave no stub and are not in the
   *  bundle; the seal commits to the count. 0 in a file from before it was
   *  recorded. */
  loggedWithheld: number
  inexact: number
}

/** The summary of a verdict, read from the verified copy's own operators.json. */
export function viewSummary(verdict: BundleVerdict, bundleDir: string, counts: { rows: number; inexact: number }, now = Date.now()): ViewSummary {
  const signers: ViewSummary['signers'] = []
  for (const [operatorId, keys] of bundleOperatorKeys(bundleDir) ?? new Map()) {
    for (const k of keys) signers.push({ fingerprint: keyFingerprint(k.publicKey), operatorId })
  }
  const changes = (verdict.keyChanges?.changes ?? []).map((c) => ({ operatorId: c.operatorId, previous: c.previousFingerprint, next: c.fingerprint, endorsed: c.endorsed }))
  return {
    v: 2,
    completedAt: now,
    category: verdict.category,
    signers: signers.slice(0, MAX_SUMMARY_ITEMS),
    signersMore: Math.max(0, signers.length - MAX_SUMMARY_ITEMS),
    keyChanges: changes.slice(0, MAX_SUMMARY_ITEMS),
    keyChangesMore: Math.max(0, changes.length - MAX_SUMMARY_ITEMS),
    rows: counts.rows,
    stubs: verdict.withheld?.stubs ?? 0,
    loggedWithheld: verdict.withheld ? WITHHELD_COUNT_KEYS.reduce((n, k) => n + verdict.withheld!.logged[k], 0) : 0,
    inexact: counts.inexact,
  }
}

const CATEGORIES: readonly string[] = Object.freeze(['verified', 'notAuthenticated', 'keyChangeUnendorsed'])
const FINGERPRINT = /^[0-9a-f]{64}$/
const count = (n: unknown): number => (Number.isSafeInteger(n) && (n as number) >= 0 ? (n as number) : 0)

/** The banner facts of a view folder, every string sanitized; null when the
 *  file is not a plain file or names a verdict a view does not open with. A
 *  v1 file (an import before B2c) gives the category and date only. */
export function readViewSummary(viewDir: string, file: string): ViewSummary | null {
  const at = path.join(viewDir, file)
  let raw: Record<string, unknown>
  try {
    if (!fs.lstatSync(at).isFile()) return null
    raw = JSON.parse(fs.readFileSync(at, 'utf8')) as Record<string, unknown>
  } catch { return null }
  if (!raw || typeof raw !== 'object' || !CATEGORIES.includes(raw.category as string)) return null
  const list = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object').slice(0, MAX_SUMMARY_ITEMS) : [])
  const fp = (v: unknown): string | null => (typeof v === 'string' && FINGERPRINT.test(v) ? v : null)
  return {
    v: raw.v === 2 ? 2 : 1,
    completedAt: count(raw.completedAt),
    category: raw.category as ViewSummary['category'],
    signers: list(raw.signers).flatMap((s) => { const f = fp(s.fingerprint); return f ? [{ fingerprint: f, operatorId: bundleText(s.operatorId ?? '') }] : [] }),
    signersMore: count(raw.signersMore),
    keyChanges: list(raw.keyChanges).flatMap((c) => {
      const next = fp(c.next)
      return next ? [{ operatorId: bundleText(c.operatorId ?? ''), previous: fp(c.previous), next, endorsed: c.endorsed === true }] : []
    }),
    keyChangesMore: count(raw.keyChangesMore),
    rows: count(raw.rows),
    stubs: count(raw.stubs),
    loggedWithheld: count(raw.loggedWithheld),
    inexact: count(raw.inexact),
  }
}
