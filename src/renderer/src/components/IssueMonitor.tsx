import { useEffect, useRef } from 'react'
import { useI18n } from '../i18n'
import { toast } from './Toast'
import { raiseIssue, clearIssue, snapshotIssues } from '../lib/issues'
import { useAppCounts } from '../lib/useAppCounts'
import { integrityFault } from '../lib/integrityPulse'
import { scopeIssue } from '../lib/scopeIssue'
import { captureIssueView, dashboardCaptureFailure } from '../lib/captureIssue'
import { settingsTarget } from '../lib/navigation'
import { useCaptureHealthState } from '../lib/useCaptureHealth'
import { useIpStatus } from './shell/IpStatus'

// Raises and clears the standing conditions (lib/issues): capture, chain
// integrity, scope and the IP lookup. It draws nothing. It is mounted for as
// long as a project is open, whatever view is on screen, because the surfaces
// that show these conditions (the recording status, the banner, the overview)
// read the store and do not fill it.

export function IssueMonitor({ dashboardIssuesVisible = false }: {
  /** The overview's issue list is on screen, so a partial failure needs no toast. */
  dashboardIssuesVisible?: boolean
}): null {
  const { t } = useI18n()
  const { scopeConfigured, scopeUnknown, loading: countsLoading } = useAppCounts()
  const { status: ipStatus } = useIpStatus()
  const offline = ipStatus?.offline === true
  // 30 s: always mounted, and it only has to notice a change. A failed read is
  // not a verdict: status goes 'unknown' and nothing below is raised or cleared.
  const capture = useCaptureHealthState(30_000)

  // The previous verdict, so the toast fires once, on the change itself.
  const prevVerdict = useRef<'healthy' | 'partial' | 'dark' | null>(null)
  useEffect(() => {
    // The chain gets the same tick: a drifted chain or a dead anchor loop costs
    // the defensibility of everything already written. Three cheap reads; the
    // broken sample comes with the health payload.
    let live = true
    const loadIntegrity = (sampleBroken: boolean): void => {
      void Promise.all([
        window.redlog.chain.length(),
        window.redlog.events.getCount('chained'),
        window.redlog.chain.anchors()
      ]).then(([chainLen, eventCount, anchors]) => {
        if (!live) return
        const newest = offline ? undefined : anchors[0]
        const fault = integrityFault({
          chainLen,
          eventCount,
          lastAnchor: newest ? { createdAt: newest.createdAt, status: newest.status } : null,
          sampleBroken
        })
        if (!fault) { clearIssue('integrity'); return }
        raiseIssue({
          id: 'integrity',
          tier: 'attention',
          title: t(`issues.integrity.${fault.kind}`, fault.vars),
          detail: t(fault.kind === 'anchor-failed' ? 'evidence.anchorNeverAccepted' : 'issues.integrityDetail'),
          view: 'evidence', // the Evidence page, where verification lives
          // A dead or failed anchor loop is answered by submitting again. A
          // drifted chain or a broken row is not: the walk says how bad it is.
          fix: fault.kind === 'anchor-failed' || fault.kind === 'anchor-stale' ? 'anchor-now' : 'verify-chain'
        })
      }).catch(() => { /* a failed probe must not clear a real fault */ })
    }

    if (capture.status !== 'ok') return
    const h = capture.health
    if (!h || typeof h !== 'object' || !('verdict' in h)) return
    const dbErr = h.lastDbError
    const title = h.verdict === 'healthy' ? '' : h.verdict === 'dark' ? t('statusBar.captureDark') : dashboardCaptureFailure(h, t)
    // A dark or partial pipeline is a condition, so it goes to the store
    // rather than toasting on every poll (§9). The change from healthy is an
    // event, and that one toasts.
    if (h.verdict === 'healthy') {
      clearIssue('capture')
    } else {
      raiseIssue({
        id: 'capture',
        tier: 'attention',
        title,
        detail: dbErr ? `${dbErr.source}: ${dbErr.message.slice(0, 120)}` : t('issues.captureDetail'),
        view: captureIssueView(h)
      })
    }
    if (prevVerdict.current === 'healthy' && h.verdict !== 'healthy' && !(h.verdict === 'partial' && dashboardIssuesVisible)) {
      toast(title, { type: 'warning', why: t('issues.captureDetail'), detail: dbErr ? `${dbErr.source}: ${dbErr.message}` : undefined })
    }
    prevVerdict.current = h.verdict
    loadIntegrity(!!h.lastSampleBroken)
    return () => { live = false }
  }, [capture, dashboardIssuesVisible, offline, t])

  // Not while the first read is in flight: `scopeConfigured` starts false, so
  // every launch would show a pending condition and take it away again.
  useEffect(() => {
    const s = scopeIssue({ loading: countsLoading, configured: scopeConfigured, unknown: scopeUnknown })
    if (!s) { clearIssue('scope'); return }
    raiseIssue({
      id: 'scope', tier: s.tier,
      title: t(s.titleKey), detail: t(s.detailKey),
      view: settingsTarget('scope'), fix: s.fix
    })
  }, [countsLoading, scopeConfigured, scopeUnknown, t])

  useEffect(() => {
    if (!offline) return
    clearIssue('anchor')
    if (snapshotIssues().some(({ id, fix }) => id === 'integrity' && fix === 'anchor-now')) clearIssue('integrity')
  }, [offline])

  // A lookup that errored says the answer is unknown, not that the address is
  // exposed.
  const ipError = offline ? null : ipStatus?.error
  useEffect(() => {
    if (!ipError) { clearIssue('ip'); return }
    raiseIssue({ id: 'ip', tier: 'pending', title: t('ip.lookupFailed'), detail: t('issues.ipLookupDetail'), view: settingsTarget('network') })
  }, [ipError, t])

  return null
}
