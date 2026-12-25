import { useCallback, useEffect, useId, useReducer, useState } from 'react'
import { Button } from './Button'
import { IconButton } from './IconButton'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { toast } from './Toast'
import { useI18n } from '../i18n'
import { formatDateTime, formatWhen, useDisplayZone } from '../lib/time'
import { useReadState } from '../lib/readState'
import { createThrottledRead } from '../lib/throttledRead'
import { ANCHOR_DEAD_HOURS } from '../lib/integrityPulse'
import { anchorNowWithFeedback, upgradeAnchorsWithFeedback, verifyChainWithFeedback, verifyVerdict, type FullVerifyResult, type VerifyVerdict } from '../lib/chainActions'
import { getOpenVerification, verifyInFlight, VERIFY_UPDATED_EVENT, type VerifyRecord } from '../lib/verifyResultCache'
import { visibleInterval } from '../lib/visibleInterval'
import type { ChainAnchorInfo } from '../../../preload/api-contract'

// Is the evidence intact? The Evidence page's answer, above every tab (owner's
// ruling 6, 2026-11-12: verification moved here from Settings).
//
// The block never says more than was checked. The result is this run's last
// walk or nothing ("not verified yet" after a restart); it names when it ran
// and how many entries it walked, and entries that arrived since are named as
// not verified, so a tick never covers rows nobody walked. The headline is the
// shared verdict, so an anchor mismatch or incomplete signatures never read
// "intact". Below it, what is known without walking: the chain's length and
// the latest anchor, a failed or stale one worded as such.

type Translate = (key: string, vars?: Record<string, string | number>) => string

// The headline names the worst thing the verdict found; the line that would
// repeat it further down is left out. Each carries a shape as well as a colour.
const VERDICT_KEY: Record<VerifyVerdict, string> = {
  broken: 'settings.integrityFullBroken',
  'anchor-mismatch': 'settings.integrityFullAnchorMismatch',
  'signatures-incomplete': 'settings.integrityFullAuthFailed',
  intact: 'settings.integrityFullOk'
}
// The anchor-mismatch string carries its own ⚠.
const VERDICT_MARK: Record<VerifyVerdict, string> = { broken: '✗', 'anchor-mismatch': '', 'signatures-incomplete': '▲', intact: '✓' }
const VERDICT_TEXT: Record<VerifyVerdict, string> = {
  broken: 'text-redlog-danger', 'anchor-mismatch': 'text-redlog-danger', 'signatures-incomplete': 'text-redlog-warn', intact: 'text-redlog-safe'
}

const STATUS_CLASS: Record<string, string> = {
  complete: 'bg-redlog-safe/12 text-redlog-safe',
  partial: 'bg-redlog-warn/12 text-redlog-warn',
  failed: 'bg-redlog-danger/12 text-redlog-danger'
}
const statusLabel = (t: Translate, s: string): string => t(`settings.integrityStatus${s.charAt(0).toUpperCase() + s.slice(1)}`)

const n = (v: number): string => v.toLocaleString()

/** Something on the record that is not clean. `danger` is a fault in the
 *  record or its timestamping; `warn` qualifies what a tick may claim. */
interface Finding {
  id: string; tone: 'danger' | 'warn' | 'neutral'; text: string
  /** The fuller sentence, for the disclosure. */
  detail?: string
  /** Said by the result's own lines in the disclosure, so not listed twice there. */
  inResult?: boolean
}
const TONE: Record<Finding['tone'], string> = { danger: 'text-redlog-danger', warn: 'text-redlog-warn', neutral: 'text-redlog-text-dim' }

interface Reading {
  record: VerifyRecord | null
  /** null while unknown; `lenFailed` says the read failed. */
  len: number | null
  lenFailed: boolean
  anchors: ChainAnchorInfo[] | null
  anchorsFailed: boolean
  offline: boolean
  now: number
}

/** Entries no landed anchor covers, or null when unknown. A failed
 *  submission timestamped nothing, so it covers nothing. */
function unanchoredCount(anchors: ChainAnchorInfo[] | null, len: number | null): number | null {
  if (!anchors || len === null) return null
  const landed = anchors.find((a) => a.status !== 'failed')
  return Math.max(0, len - (landed?.eventCount ?? 0))
}

/** Every abnormal state the block knows of, worst first. The verdict is not
 *  among them: it has its own place on the line. */
function findings(r: Reading, t: Translate): Finding[] {
  const out: Finding[] = []
  const latest = r.anchors?.[0]
  if (!r.offline && latest?.status === 'failed') out.push({ id: 'anchor-failed', tone: 'danger', text: t('evidence.externalTimestampAbsent'), detail: t('issues.integrity.anchor-failed') })
  if (r.record) {
    const verdict = verifyVerdict(r.record.result as FullVerifyResult)
    const walked = r.record.result.walked ?? 0
    // A broken walk stopped at the break: the rows after it were never
    // reached, and the verdict already says so.
    if (verdict !== 'broken') {
      if (r.lenFailed) out.push({ id: 'since-unknown', tone: 'warn', text: `▲ ${t('evidence.sinceUnknownShort')}`, detail: `▲ ${t('evidence.sinceUnknown')}` })
      else if (r.len !== null && r.len > walked) out.push({ id: 'added-since', tone: 'warn', text: `▲ ${t('evidence.addedSince', { n: n(r.len - walked) })}` })
      else if (r.len !== null && r.len < walked) out.push({ id: 'changed-since', tone: 'warn', text: `▲ ${t('evidence.changedSince')}` })
    }
    // What qualifies a tick. Incomplete signatures are already the verdict.
    const res = r.record.result as FullVerifyResult
    if (res.ok && verdict !== 'signatures-incomplete' && res.signedCount !== undefined && res.authentication !== 'verified') {
      out.push({ id: 'signatures', tone: 'warn', inResult: true, text: `▲ ${t('evidence.signaturesUnchecked', { n: n((res.unsignedCount ?? 0) + (res.noPubKeyCount ?? 0)) })}` })
    }
    // Spec 073 FR-039: a signing key that changed without the previous key's
    // endorsement. The rows after it are signed by a key only the change row
    // vouches for, so its fingerprint is what to compare out of band.
    const unendorsed = res.ok ? (res.keyChanges ?? []).filter((c) => !c.endorsed && c.previousFingerprint !== null) : []
    if (unendorsed.length > 0) {
      out.push({
        id: 'key-change-unendorsed', tone: 'warn',
        text: `▲ ${t('evidence.keyChangeUnendorsed', { n: n(unendorsed.length) })}`,
        detail: unendorsed.map((c) => `▲ ${t('evidence.keyChangeUnendorsedDetail', { time: formatDateTime(c.at, { seconds: true }), fingerprint: c.fingerprint, rows: n(res.unendorsedSignedCount ?? 0) })}${c.returnsToKeyUsedUntil == null ? '' : ` ${t('evidence.keyChangeReturnsDetail', { fingerprint: c.fingerprint, until: formatDateTime(c.returnsToKeyUsedUntil, { seconds: true }) })}`}`).join(' ')
      })
    }
    if (res.ok && res.anchor == null) out.push({ id: 'no-anchor-checked', tone: 'warn', inResult: true, text: `▲ ${t('evidence.noAnchorChecked')}` })
    if (res.clockAnomalies && res.clockAnomalies.length > 0) {
      out.push({ id: 'clock', tone: 'warn', inResult: true, text: `▲ ${t('settings.integrityFullClockAnomalies', { n: String(res.clockAnomalies.length) })}` })
    }
  } else if (r.lenFailed) out.push({ id: 'length-failed', tone: 'warn', text: `▲ ${t('evidence.lengthFailed')}` })
  if (r.anchorsFailed) out.push({ id: 'anchors-failed', tone: 'warn', text: `▲ ${t('evidence.anchorsFailed')}` })
  // Stale only while something waits for an anchor: an idle chain that the
  // last anchor covers, or an air-gapped one, is not overdue.
  const unanchored = unanchoredCount(r.anchors, r.len)
  if (!r.offline && latest && latest.status !== 'failed' && unanchored !== 0) {
    const hours = Math.floor((r.now - latest.createdAt) / 3_600_000)
    if (hours >= ANCHOR_DEAD_HOURS) out.push({ id: 'anchor-stale', tone: 'warn', text: `▲ ${t('issues.integrity.anchor-stale', { days: Math.max(1, Math.floor(hours / 24)) })}` })
  }
  if (r.offline) out.push({ id: 'skipped-offline', tone: 'neutral', text: t('settings.integritySkippedOffline') })
  return out
}

// The quiet parts of the line give way first; each keeps its full text in a title.
const QUIET = 'min-w-0 truncate text-redlog-text-dim'
const LOUD = 'shrink-0 whitespace-nowrap font-semibold'

/** The one line: when, the verdict, how many were walked, and the worst other
 *  finding, with a count of the rest. */
function ResultLine({ record, list, t }: { record: VerifyRecord | null; list: Finding[]; t: Translate }): JSX.Element {
  const r = record?.result as FullVerifyResult | undefined
  const verdict = r ? verifyVerdict(r) : null
  // One abnormal state on the line. A verdict that is not intact is it, unless
  // a warning verdict sits beside a fault in the timestamping, which is worse.
  const worst = !verdict || verdict === 'intact' || (verdict === 'signatures-incomplete' && list[0]?.tone === 'danger') ? list[0] : undefined
  const rest = list.length - (worst ? 1 : 0)
  const time = record ? t('evidence.verifiedAt', { time: formatWhen(record.verifiedAt, { seconds: true }) }) : ''
  const walked = r ? t('settings.integrityFullWalked', { n: n(r.walked ?? 0) }) : ''
  // Clean words may give way (an intact tick truncates before a warning
  // does); an abnormal one never does.
  const verdictClass = verdict === 'intact' ? `min-w-0 truncate font-semibold ${VERDICT_TEXT.intact}` : `${LOUD} ${verdict ? VERDICT_TEXT[verdict] : ''}`
  const verdictText = verdict ? t(verdict === 'anchor-mismatch' ? 'evidence.verdictMismatch' : VERDICT_KEY[verdict]) : ''
  return <span data-testid="evidence-verify-result" className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden text-xs tabular-nums">
    {!record || !verdict
      ? <span className="shrink-0 whitespace-nowrap text-redlog-text-dim">{t('evidence.notVerified')}</span>
      : <>
        <span className={QUIET} title={time}>{time}</span>
        <span className={verdictClass} title={verdictText}>
          <span aria-hidden="true">{VERDICT_MARK[verdict] || '⚠'} </span>{verdictText}
        </span>
      </>}
    {worst && <span className={`${LOUD} ${TONE[worst.tone]}`}>{worst.text}</span>}
    {rest > 0 && <span data-testid="evidence-verify-more" className={`${LOUD} text-redlog-text-dim`} title={list.slice(1).map((f) => f.text).join('\n')}>+{rest}</span>}
    {walked && <span className={QUIET} title={walked}>{walked}</span>}
  </span>
}

/** The lines of the last result that the headline does not already say. */
function ResultDetail({ r, t }: { r: FullVerifyResult; t: Translate }): JSX.Element {
  const verdict = verifyVerdict(r)
  const anchored = r.anchor != null
  return <ul data-testid="evidence-verify-detail" className="space-y-0.5 font-mono text-xs text-redlog-text-dim">
    {/* A broken walk counted signatures only up to the break. */}
    {r.ok && r.signedCount !== undefined && (
      <li className={r.authentication !== 'verified' ? 'text-redlog-warn' : undefined}>
        {t('settings.integrityFullSignatures', { signed: n(r.signedCount), unchecked: n((r.unsignedCount ?? 0) + (r.noPubKeyCount ?? 0)) })}
      </li>
    )}
    {r.authentication === 'failed' && r.ok && <>
      {r.authenticationReasons?.map((reason) => <li key={reason} className="break-all text-redlog-warn">{reason}</li>)}
      {r.firstUncheckedEventId && <li className="break-all text-redlog-warn">{r.firstUncheckedEventId}</li>}
    </>}
    {!r.ok && r.brokenAtEventId && <li className="break-all text-redlog-danger">{t('settings.integrityFullBrokenAt')}: {r.brokenAtEventId}</li>}
    {!r.ok && r.brokenReason && <li className="break-all">{t('settings.integrityFullReason')}: {r.brokenReason}</li>}
    {/* The walk compares with the latest anchor whatever its status. A failed
        one was never accepted by a calendar: its stored head may match, but
        it timestamps nothing, so "matches" would be a second green tick for
        an anchor that proves nothing. */}
    {anchored && verdict !== 'anchor-mismatch' && r.ok && r.anchorMatchesWalkedHead && (r.anchor as ChainAnchorInfo).status !== 'failed' && <li>{t('settings.integrityFullAnchorMatch')}</li>}
    {anchored && verdict !== 'anchor-mismatch' && r.ok && (r.anchor as ChainAnchorInfo).status === 'failed' && <li className="text-redlog-warn">▲ {t('evidence.anchorNeverAccepted')}</li>}
    {/* The line says "Anchor mismatch"; this is the sentence. */}
    {verdict === 'anchor-mismatch' && <li className="text-redlog-danger">{t('settings.integrityFullAnchorMismatch')}</li>}
    {!anchored && r.ok && <li className="text-redlog-warn">{t('settings.integrityFullNoAnchor')}</li>}
    {r.currentHead && <li className="break-all">{t('evidence.walkedHead', { hash: r.currentHead })}</li>}
    {r.clockAnomalies && r.clockAnomalies.length > 0 && (
      <li className="text-redlog-warn">{t('settings.integrityFullClockAnomalies', { n: String(r.clockAnomalies.length) })}</li>
    )}
  </ul>
}

/** One anchor: status, time, count, head and each calendar's receipt. */
function AnchorCard({ a, offline, t }: { a: ChainAnchorInfo; offline: boolean; t: Translate }): JSX.Element {
  return <div data-testid="anchor-card" className="rounded border border-redlog-border bg-redlog-surface/50 p-2">
    <div className="flex items-center gap-2 text-xs">
      <span className={`rounded px-1.5 py-0.5 text-xs ${STATUS_CLASS[a.status] ?? 'bg-redlog-elevated text-redlog-text-dim'}`}>{statusLabel(t, a.status)}</span>
      <span className="font-mono text-xs tabular-nums text-redlog-text-dim">{formatDateTime(a.createdAt, { seconds: true })}</span>
      <span className="text-xs text-redlog-text-dim">{t('settings.integrityEvents', { n: n(a.eventCount) })}</span>
    </div>
    <p className="mt-1 break-all font-mono text-xs text-redlog-text-dim">
      <span className="text-redlog-text-faint">{t('settings.integrityHeadHash')}: </span>{a.headHash.slice(0, 32)}…
    </p>
    {a.calendarReceipts.length > 0 && <div className="mt-1 flex flex-wrap gap-1">
      {a.calendarReceipts.map((r, i) => {
        // A complete submission has calendar receipts. An upgraded receipt has a Bitcoin attestation.
        const upgradeOff = offline && r.ok && !r.upgraded
        const label = t(!r.ok ? 'evidence.receiptFailed' : r.upgraded ? 'evidence.receiptUpgraded'
          : upgradeOff ? 'evidence.receiptUpgradeOff' : 'evidence.receiptPending')
        return <span key={i}
          title={r.ok ? `${r.calendar} — ${r.upgradedBytes ?? r.receiptB64?.length ?? 0} B ${r.upgraded ? '(UPGRADED)' : upgradeOff ? `(${label})` : '(pending)'}` : `${r.calendar} — ${r.error}`}
          className={`rounded px-1.5 py-0.5 font-mono text-xs ${upgradeOff ? 'bg-redlog-elevated text-redlog-text-dim' : r.upgraded ? 'bg-redlog-cyan/15 text-redlog-cyan' : r.ok ? 'bg-redlog-safe/12 text-redlog-safe' : 'bg-redlog-danger/12 text-redlog-danger'}`}>
          {calendarHost(r.calendar)} · {label}
        </span>
      })}
    </div>}
  </div>
}

function calendarHost(url: string): string {
  try { return new URL(url).hostname.split('.').slice(-3).join('.') } catch { return url }
}

/** The latest anchor as one line: when, its status, and how many entries no
 *  landed anchor covers. A failed, stale or skipped anchor is a finding, said
 *  on the block's line and listed above this one. */
function AnchorLine({ anchors, chainLen, t }: { anchors: ChainAnchorInfo[]; chainLen: number | null; t: Translate }): JSX.Element {
  const latest = anchors[0]
  // What is timestamped externally is what the last anchor that did not fail
  // covers; a failed submission timestamped nothing.
  const unanchored = unanchoredCount(anchors, chainLen)
  // With no anchor at all, "not anchored yet" is the whole statement.
  if (!latest) return <span>{t('evidence.anchorNone')}</span>
  // The calendars that accepted the latest submission: where the timestamp
  // came from, read from the anchor and not worded from a list.
  const hosts = [...new Set(latest.calendarReceipts.filter((r) => r.ok).map((r) => calendarHost(r.calendar)))]
  return <span className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
    <span className="font-mono tabular-nums">{formatWhen(latest.createdAt, { seconds: true })}</span>
    <span>{statusLabel(t, latest.status)}</span>
    {hosts.length > 0 && <span data-testid="anchor-hosts" className="font-mono">{hosts.join(', ')}</span>}
    {unanchored !== null && unanchored > 0 && <span className="font-mono">{t('evidence.unanchored', { n: n(unanchored) })}</span>}
  </span>
}

/** What is true before any verification has run: the chain's length, the
 *  latest anchor, and the signature count of the last walk (or that there was
 *  none). A label and a value each; the walk's verdict stays on the line above. */
function StandingRows({ len, lenFailed, anchors, anchorsFailed, offline, record, t }: {
  len: number | null; lenFailed: boolean; anchors: ChainAnchorInfo[] | null; anchorsFailed: boolean
  offline: boolean; record: VerifyRecord | null; t: Translate
}): JSX.Element {
  const res = record?.result as FullVerifyResult | undefined
  const signatures = !res ? t('evidence.notVerified')
    : res.signedCount === undefined ? '—'
    : t('evidence.signedOfTotal', { signed: n(res.signedCount), total: n(res.signedCount + (res.unsignedCount ?? 0) + (res.noPubKeyCount ?? 0)) })
  return <dl data-testid="evidence-standing" className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1 text-sm text-redlog-text-dim">
    <dt className="text-redlog-text-faint">{t('evidence.chain')}</dt>
    <dd data-testid="standing-chain" className="m-0 font-mono tabular-nums">
      {lenFailed ? t('evidence.readFailed') : len !== null ? t('settings.integrityEvents', { n: n(len) }) : ''}
    </dd>
    <dt className="text-redlog-text-faint">{t('evidence.anchor')}</dt>
    <dd data-testid="standing-anchor" className="m-0 min-w-0">
      {anchorsFailed ? t('evidence.readFailed') : offline ? t('settings.integritySkippedOffline') : anchors ? <AnchorLine anchors={anchors} chainLen={len} t={t} /> : null}
    </dd>
    <dt className="text-redlog-text-faint">{t('evidence.signatures')}</dt>
    <dd data-testid="standing-signatures" className="m-0 font-mono tabular-nums">{signatures}</dd>
  </dl>
}

/** The Evidence heading and, beside it, the block's one line; the rest of
 *  the block opens below them. The heading is passed in so the two share one
 *  row: the header is then no taller than the heading alone, which a short
 *  window at high zoom needs (the tabs must not push the page out of reach). */
export function EvidenceVerify({ heading, standing = false }: { heading: JSX.Element; standing?: boolean }): JSX.Element {
  const { t } = useI18n()
  useDisplayZone()
  // The length carries when its read started: a length read before the last
  // walk finished says nothing about what arrived after it.
  const chainLen = useReadState(async () => {
    const startedAt = Date.now()
    return { value: await window.redlog.chain.length(), startedAt }
  })
  const anchors = useReadState<ChainAnchorInfo[]>(() => window.redlog.chain.anchors())
  const [anchoring, setAnchoring] = useState(false)
  const [upgrading, setUpgrading] = useState(false)
  const [offline, setOffline] = useState(false)
  useEffect(() => {
    const ip = window.redlog.ip
    let live = true
    const off = ip?.onStatus?.((status) => { live = false; setOffline(status.offline === true) })
    void ip?.getStatus?.().then((status) => {
      if (live && status) setOffline(status.offline === true)
    }).catch(() => {})
    return () => { live = false; off?.() }
  }, [])
  const { retry: rereadLength } = chainLen
  const { retry: rereadAnchors } = anchors

  // The last walk and whether one is running live in the module beside the
  // cache (lib/verifyResultCache), read during render: a remount shows them on
  // its first frame, and leaving the page mid-walk does not forget the walk.
  const [, bump] = useReducer((x: number) => x + 1, 0)
  const record = getOpenVerification()
  const verifying = verifyInFlight() !== null
  // How far the running walk has got, from main, once per thousand rows.
  // Cleared when no walk runs, so a finished walk shows its result line.
  const [progress, setProgress] = useState<{ walked: number; total: number } | null>(null)
  useEffect(() => {
    if (!verifying) { setProgress(null); return }
    return window.redlog.chain.onVerifyProgress?.((p) => setProgress(p))
  }, [verifying])
  useEffect(() => {
    // Every walk (here, or the dashboard's fix button) and its start and end.
    const onUpdate = (): void => { bump(); rereadLength() }
    window.addEventListener(VERIFY_UPDATED_EVENT, onUpdate)
    return () => window.removeEventListener(VERIFY_UPDATED_EVENT, onUpdate)
  }, [rereadLength])

  // "Added since" and "not anchored" follow the chain while the page is open:
  // at most one re-read a second under live batches, and a trailing one after
  // the last. A debounce re-armed per batch never fired under steady traffic,
  // which left "✓ intact" unqualified while rows kept chaining.
  useEffect(() => {
    const live = createThrottledRead({ read: () => { rereadLength(); rereadAnchors() }, minIntervalMs: 1000 })
    const unsub = window.redlog.events.onNewBatch(() => live.request())
    // A fresh anchor lands without an event of its own; read the list on a
    // minute's tick as the dashboard does, so "stale" clears by itself.
    const stopAnchorTimer = visibleInterval(rereadAnchors, 60_000)
    return () => { unsub(); live.dispose(); stopAnchorTimer() }
  }, [rereadLength, rereadAnchors])

  const handleVerify = useCallback(async (): Promise<void> => {
    try {
      await verifyChainWithFeedback(t)
    } catch (e) {
      // The walk did not run: the last result (or "not verified yet") stands.
      toast(t('evidence.verifyFailed'), { type: 'error', detail: e instanceof Error ? e.message : String(e) })
    }
  }, [t])

  const handleAnchor = async (): Promise<void> => {
    setAnchoring(true)
    const r = await anchorNowWithFeedback(t, () => { void handleAnchor() }, () => { setOffline(true) })
    setAnchoring(false)
    if (r) rereadAnchors()
  }

  const handleUpgrade = async (): Promise<void> => {
    setUpgrading(true)
    try {
      await upgradeAnchorsWithFeedback(t)
    } catch (e) {
      toast(t('evidence.upgradeFailed'), { type: 'error', detail: e instanceof Error ? e.message : String(e) })
    } finally {
      setUpgrading(false)
      rereadAnchors()
    }
  }

  // A re-read keeps the last value on screen; a failed one shows nothing it
  // cannot stand behind.
  const lenRead = chainLen.state.phase === 'failed' ? null : chainLen.state.value
  const len = lenRead?.value ?? null
  const anchorList = anchors.state.phase === 'failed' ? null : anchors.state.value
  const shown = record
  // Compared with the walk only once the length on screen was read after it.
  const lenSinceWalk = record && lenRead && lenRead.startedAt < record.verifiedAt ? null : len
  // Upgrade has something to do only while a calendar receipt is pending.
  const anyPending = anchorList?.some((a) => a.calendarReceipts.some((r) => r.ok && !r.upgraded)) ?? false
  const list = findings({
    record: shown, len: lenSinceWalk, lenFailed: chainLen.state.phase === 'failed',
    anchors: anchorList, anchorsFailed: anchors.state.phase === 'failed', offline, now: Date.now()
  }, t)
  const clean = !shown || verifyVerdict(shown.result as FullVerifyResult) === 'intact'

  // Open by default when the verdict is not clean; the operator's own toggle
  // wins until the next result arrives.
  const [openFor, setOpenFor] = useState<{ at: number | null; open: boolean }>({ at: null, open: false })
  const resultAt = shown?.verifiedAt ?? null
  const open = openFor.at === resultAt ? openFor.open : !clean
  const detailsId = useId()
  const anchorButtons = <span className="flex shrink-0 items-center gap-2">
    <Button level="quiet" size="compact" onClick={() => { void handleAnchor() }} disabled={offline || anchoring}>
      {anchoring ? t('settings.integrityAnchoring') : t('settings.integrityAnchorNow')}
    </Button>
    {anyPending && <Button level="quiet" size="compact" onClick={() => { void handleUpgrade() }} disabled={offline || upgrading}>
      {upgrading ? t('evidence.upgrading') : t('settings.integrityUpgradeAll')}
    </Button>}
  </span>

  return <section data-testid="evidence-verify" aria-label={t('evidence.verify')} className="min-w-0">
    <div className="flex min-w-0 items-center gap-4">
      {heading}
      <div data-testid="evidence-verify-line" className="flex min-w-0 flex-1 items-center gap-2">
        <Button level="primary" size="compact" className="shrink-0" onClick={() => { void handleVerify() }} disabled={verifying}>
          {verifying ? t('settings.integrityVerifying') : t('evidence.verify')}
        </Button>
        {verifying && progress && progress.total > 0
          ? <span data-testid="evidence-verify-progress" role="progressbar" aria-label={t('settings.integrityVerifying')}
              aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={Math.min(progress.walked, progress.total)}
              className="min-w-0 flex-1 truncate text-xs tabular-nums text-redlog-text-dim">
              {t('evidence.verifyProgress', { walked: n(Math.min(progress.walked, progress.total)), total: n(progress.total) })}
            </span>
          : <ResultLine record={shown} list={list} t={t} />}
        <IconButton label={t('evidence.details')} aria-expanded={open} aria-controls={detailsId}
          className="h-7 w-7 shrink-0 border border-redlog-border text-redlog-text-dim hover:bg-redlog-elevated hover:text-redlog-text"
          onClick={() => setOpenFor({ at: resultAt, open: !open })}>
          {open ? <ChevronUp size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
        </IconButton>
      </div>
    </div>
    {standing && <StandingRows len={len} lenFailed={chainLen.state.phase === 'failed'} anchors={anchorList} anchorsFailed={anchors.state.phase === 'failed'} offline={offline} record={shown} t={t} />}
    {open && <div id={detailsId} data-testid="evidence-verify-details" className="mt-2 max-h-[40vh] space-y-2 overflow-auto">
      {list.some((f) => !f.inResult) && <ul className="space-y-0.5 font-mono text-xs">
        {list.filter((f) => !f.inResult || !shown).map((f) => <li key={f.id} className={TONE[f.tone]}>{f.detail ?? f.text}</li>)}
      </ul>}
      {shown && <ResultDetail r={shown.result as FullVerifyResult} t={t} />}
      {standing ? <div data-testid="evidence-chain-facts" className="border-t border-redlog-border pt-2">{anchorButtons}</div> : <dl data-testid="evidence-chain-facts" className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1 border-t border-redlog-border pt-2 text-xs text-redlog-text-dim">
        <dt className="text-redlog-text-faint">{t('evidence.chain')}</dt>
        <dd className="m-0 font-mono">
          {chainLen.state.phase === 'failed' ? t('evidence.readFailed') : len !== null ? t('settings.integrityEvents', { n: n(len) }) : ''}
        </dd>
        <dt className="text-redlog-text-faint">{t('evidence.anchor')}</dt>
        <dd className="m-0 flex min-w-0 flex-wrap items-center justify-between gap-2">
          {anchors.state.phase === 'failed'
            ? <span>{t('evidence.readFailed')}</span>
            : !offline && anchorList ? <AnchorLine anchors={anchorList} chainLen={len} t={t} /> : <span />}
          {anchorButtons}
        </dd>
      </dl>}
      {/* Every anchor, newest first: its head and each calendar's receipt are
          what an operator hands over, so they stay reachable here. */}
      {anchorList && anchorList.length > 0 && <div className="space-y-1">
        {anchorList.map((a) => <AnchorCard key={a.id} a={a} offline={offline} t={t} />)}
        <p className="text-xs text-redlog-text-faint">{t('evidence.otsHint')}</p>
      </div>}
    </div>}
  </section>
}
