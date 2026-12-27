import { useEffect, useRef } from 'react'
import { useI18n } from '../i18n'
import { useReadState } from '../lib/readState'
import { HEADER_GUTTER } from '../lib/pageLayout'
import { EvidenceVerify } from './EvidenceVerify'
import { TabBar, TabCount } from './TabBar'

export type EvidencePage = 'evidence' | 'screenshots' | 'loot'
const PAGES: EvidencePage[] = ['evidence', 'screenshots', 'loot']
const TAB_LABEL: Record<EvidencePage, string> = { evidence: 'evidence.overview', screenshots: 'sidebar.screens', loot: 'sidebar.loot' }

/** Heading, the verification block, and the three evidence pages as tabs.
 *  The block sits above the tabs so it answers on every one of them. The
 *  overview is a tab like the two views it summarises, so one of the three is
 *  always selected and the way back from a view is where the way in was
 *  (owner, 2026-12-22, #138 S3). A tab shows a count only when
 *  it is a total: screenshots are counted over the whole project.
 *  Loot has none here, because its page counts matches inside events and a
 *  second number for the same thing would disagree with it. */
export function EvidenceHeader({ page, onNavigate, targetId = null }: {
  page: EvidencePage
  onNavigate: (page: EvidencePage) => void
  /** A target's sections (UI v2 PR 3b): the tab's count is that target's. */
  targetId?: string | null
}): JSX.Element {
  const { t } = useI18n()
  const shots = useReadState(() => window.redlog.events.count({ filter: { agentType: 'screenshot', ...(targetId ? { targetId } : {}) } }), true, [targetId])
  const { retry: retryShots } = shots
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    // One read per burst of new events, not one per batch.
    const unsub = window.redlog.events.onNewBatch((events) => {
      if (!events.some((e) => e.agentType === 'screenshot')) return
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(retryShots, 1000)
    })
    return () => { unsub(); if (timer.current) clearTimeout(timer.current) }
  }, [retryShots])

  const counts: Record<EvidencePage, number | null> = {
    evidence: null,
    screenshots: shots.state.value,
    loot: null
  }

  return <div data-testid="evidence-header" className="flex shrink-0 px-pad pt-3"><div className="min-w-0 flex-1 space-y-2">
    {/* The heading and the verification line share one row; the block's
        disclosure, when open, sits between it and the tabs. */}
    <EvidenceVerify standing={page === 'evidence'} heading={<h1 className="shrink-0 text-lg font-semibold text-redlog-text">{t('sidebar.evidence')}</h1>} />
    <TabBar label={t('sidebar.evidence')} idPrefix="evidence-tab" viewButtons className="border-b border-redlog-border"
      selected={page} onSelect={onNavigate}
      tabs={PAGES.map((id) => {
        const count = counts[id]
        return { id, label: t(TAB_LABEL[id]),
          trailing: typeof count === 'number' ? (selected: boolean) => <TabCount testId={`tab-count-${id}`} value={count} selected={selected} /> : undefined }
      })} />
  </div>
    {/* The page below keeps a scrollbar gutter; this keeps the same one. */}
    <span aria-hidden data-scroll-gutter className={HEADER_GUTTER} />
  </div>
}
