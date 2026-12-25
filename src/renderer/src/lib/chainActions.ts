import { toast } from '../components/Toast'
import { runMutation } from './mutation'
import { raiseIssue, clearIssue } from './issues'
import { setLastVerifyResult, setVerifyInFlight, verifyInFlight, type FullVerifyResult as CachedFullVerifyResult } from './verifyResultCache'
import type { ChainAnchorInfo } from '../../../preload/api-contract'

// The two acts that answer an integrity fault, with the toast and the issue
// each result implies.
//
// They are performed on the Evidence page's verification block and also
// reached from the dashboard, which offers the same two as the fix on the
// issue they belong to (§9). Two copies of "did the anchor land, and what does
// the issue list say now" is the kind of pair that agrees on the day it is
// written and not afterwards — so there is one copy, and the block keeps only
// what is genuinely its own: the busy flags, the anchor list and the result.

/** Where an integrity issue sends the operator: the Evidence page, whose
 *  verification block sits above every tab (owner's ruling 6, 2026-11-12). */
const VERIFY_VIEW = 'evidence'

type T = (key: string, vars?: Record<string, string | number>) => string

export interface FullVerifyResult {
  ok: boolean
  walked?: number
  brokenAtEventId?: string | null
  brokenReason?: string | null
  currentHead?: string | null
  anchor?: ChainAnchorInfo | null
  anchorMatchesWalkedHead?: boolean
  clockAnomalies?: Array<{ eventId: string; reason: string }>
  signedCount?: number
  unsignedCount?: number
  noPubKeyCount?: number
  authentication?: 'verified' | 'none' | 'failed'
  authenticationReasons?: string[]
  firstUncheckedEventId?: string | null
  badSignatureAtEventId?: string | null
  /** Spec 073 FR-039: the signing-key changes the walk followed. */
  keyChanges?: Array<{ operatorId: string; eventId: string; at: number; fingerprint: string; previousFingerprint: string | null; reason: string; endorsed: boolean; returnsToKeyUsedUntil?: number | null }>
  unendorsedSignedCount?: number
}

/** What one verify result concludes, worst first. The detail card's headline
 *  and the chain issue below both read this, so one result cannot be headed
 *  "intact" above lines saying the anchor or the signatures failed while the
 *  issue list calls it broken. A chain re-hashed end to end, or cut short,
 *  still walks cleanly; only the anchor disagrees, and that is a broken chain
 *  too. Incomplete signatures leave the chain intact (`ok` stays true in the
 *  walk) but are not a clean result either. */
export type VerifyVerdict = 'broken' | 'anchor-mismatch' | 'signatures-incomplete' | 'intact'

export function verifyVerdict(r: FullVerifyResult): VerifyVerdict {
  if (!r.ok) return 'broken'
  if (r.anchor != null && !r.anchorMatchesWalkedHead) return 'anchor-mismatch'
  if (r.authentication === 'failed') return 'signatures-incomplete'
  return 'intact'
}

/** Submit the current head for timestamping. Returns the anchor, so a caller
 *  showing the anchor list can reload it, or null when there was nothing to
 *  anchor. `onRetry` is offered on the failure toast; `onSkipped` hears that an
 *  offline project did not submit, so a caller can keep saying so. */
export async function anchorNowWithFeedback(t: T, onRetry?: () => void, onSkipped?: () => void): Promise<ChainAnchorInfo | null> {
  // A rejection is said here; a null reply is the "nothing to anchor" case
  // below, not a failure.
  const reply = await runMutation(() => window.redlog.chain.anchorNow(), { failed: t('settings.anchorFailed'), isFailure: () => false })
  if (!reply.ok) return null
  const result = reply.value
  // Neither a failure nor an anchor: an offline project does not submit.
  if (result && 'skipped' in result) {
    toast(t('settings.integritySkippedOffline'), 'info')
    onSkipped?.()
    return null
  }
  if (!result) {
    toast(t('settings.integrityNoAnchors'), {
      type: 'error',
      why: t('settings.integrityNoAnchorsWhy')
    })
    return null
  }
  const ok = result.calendarReceipts.filter((r) => r.ok).length
  const total = result.calendarReceipts.length
  if (ok > 0) {
    clearIssue('anchor')
    toast(t('settings.anchored', { ok, total }), 'success')
  } else {
    raiseIssue({
      id: 'anchor', tier: 'attention',
      title: t('settings.anchorFailed'), detail: t('settings.anchorFailedWhy'),
      view: VERIFY_VIEW, fix: 'anchor-now'
    })
    toast(t('settings.anchorFailed'), {
      type: 'error',
      why: t('settings.anchorFailedWhy'),
      detail: result.calendarReceipts.map((r) => `${r.url ?? '?'}: ${r.error ?? 'no receipt'}`).join('\n'),
      ...(onRetry ? { action: { label: t('common.retry'), onClick: onRetry } } : {})
    })
  }
  return result
}

/** Upgrade pending anchors (one by id, or all). An offline project skips it. */
export async function upgradeAnchorsWithFeedback(t: T, id?: string): Promise<void> {
  const r = await window.redlog.chain.upgrade(id)
  if (!r) return
  if ('skipped' in r) { toast(t('settings.integritySkippedOffline'), 'info'); return }
  if ('upgraded' in r) toast(t('settings.integrityUpgraded', { n: r.upgraded, m: r.scanned }), r.upgraded > 0 ? 'success' : 'info')
}

/** The open project's id, or null when it cannot be read. */
const activeProjectId = (): Promise<string | null> =>
  Promise.resolve().then(() => window.redlog.project.active())
    .then((p) => (p && typeof p.id === 'string' ? p.id : null), () => null)

/** Walk every event, recompute each hash and check the latest anchor. Returns
 *  the full result, or null when the walk was abandoned because the open
 *  project changed while it ran; the issue it implies is raised here. */
export function verifyChainWithFeedback(t: T): Promise<FullVerifyResult | null> {
  // One walk at a time, wherever it was asked for: a second ask joins it.
  const running = verifyInFlight()
  if (running) return running as Promise<FullVerifyResult | null>
  const walk = walkWithFeedback(t).finally(() => setVerifyInFlight(null))
  setVerifyInFlight(walk)
  return walk
}

async function walkWithFeedback(t: T): Promise<FullVerifyResult | null> {
  const before = await activeProjectId()
  const r = await window.redlog.chain.verify()
  const after = await activeProjectId()
  // A walk that straddles a project change compared one project's anchor
  // with another's rows. Its verdict belongs to neither: it raises nothing,
  // clears nothing and is not cached.
  if (before !== after) {
    toast(t('evidence.verifyAbandoned'), 'info')
    return null
  }
  // Published to the module-level cache, with the time and the project it was
  // walked on, so the Evidence page and a fresh Timeline mount show it
  // without another walk — and never on a different project.
  setLastVerifyResult(r as CachedFullVerifyResult | null, { verifiedAt: Date.now(), projectId: before })
  // A chain that will not verify is the most consequential condition the
  // app can be in, so it stays on the issue list until a verify passes (SS9).
  // Incomplete signatures are said on the card, not raised as a broken chain.
  const verdict = verifyVerdict(r)
  if (verdict !== 'broken' && verdict !== 'anchor-mismatch') clearIssue('chain')
  else {
    raiseIssue({
      id: 'chain', tier: 'attention', title: t('issues.chainBroken'),
      detail: t(verdict === 'anchor-mismatch' ? 'issues.chainAnchorMismatchDetail' : 'issues.chainBrokenDetail'),
      view: VERIFY_VIEW, fix: 'verify-chain'
    })
  }
  return r
}
