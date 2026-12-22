import { useEffect, useRef } from 'react'
import { useI18n } from '../i18n'
import { useReadState } from '../lib/readState'
import { HEADER_GUTTER } from '../lib/pageLayout'
import { EvidenceVerify } from './EvidenceVerify'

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
export function EvidenceHeader({ page, onNavigate }: {
  page: EvidencePage
  onNavigate: (page: EvidencePage) => void
}): JSX.Element {
  const { t } = useI18n()
  const shots = useReadState(() => window.redlog.events.count({ filter: { agentType: 'screenshot' } }))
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
    <div role="tablist" aria-label={t('sidebar.evidence')} className="flex gap-4 border-b border-redlog-border">
      {PAGES.map((id, index) => {
        const count = counts[id]
        const selected = page === id
        return <button key={id} type="button" role="tab" data-view-btn={id} aria-selected={selected} tabIndex={selected ? 0 : -1}
          onClick={() => onNavigate(id)}
          onKeyDown={(e) => {
            const next = e.key === 'ArrowRight' ? PAGES[(index + 1) % PAGES.length] : e.key === 'ArrowLeft' ? PAGES[(index + PAGES.length - 1) % PAGES.length] : undefined
            if (next) { e.preventDefault(); onNavigate(next); document.querySelector<HTMLButtonElement>(`button[role="tab"][data-view-btn="${next}"]`)?.focus() }
          }}
          className={`px-1 py-2 text-sm border-b-2 ${selected ? 'border-redlog-accent text-redlog-text' : 'border-transparent text-redlog-text-dim hover:text-redlog-text'}`}>
          {t(TAB_LABEL[id])}
          {typeof count === 'number' && <span data-testid={`tab-count-${id}`} className={`ml-1.5 font-mono text-xs tabular-nums ${selected ? 'text-redlog-accent' : 'text-redlog-text-faint'}`}>{count}</span>}
        </button>
      })}
    </div>
  </div>
    {/* The page below keeps a scrollbar gutter; this keeps the same one. */}
    <span aria-hidden data-scroll-gutter className={HEADER_GUTTER} />
  </div>
}
