import { Button, FIELD_FOCUS_RING } from '../Button'
// Pieces of the Timeline that only render what they are given (UI/UX audit
// F13). Timeline.tsx had grown to ~3000 lines in one function; these moved
// out first because they hold no state of their own, so the move cannot change
// behaviour — the panel still owns every value they show.

import type { RefObject } from 'react'
import { TriangleAlert } from 'lucide-react'
import type { FullVerifyResult } from '../../lib/verifyResultCache'

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** A read that failed, in the message strip: a shape as well as a colour,
 *  announced, and its retry beside the words. `warn` is for a live batch
 *  that could not be checked — rows held back, not lost. */
export function StripAlert({ testId, message, onRetry, tone = 'danger', t }: {
  testId: string
  message: string
  onRetry: () => void
  tone?: 'danger' | 'warn'
  t: Translate
}): JSX.Element {
  return (
    <div role="alert" data-testid={testId} className={`flex items-center gap-1.5 ${tone === 'danger' ? 'text-redlog-danger' : 'text-redlog-warn'}`}>
      <TriangleAlert size={14} strokeWidth={1.5} aria-hidden="true" className="shrink-0" />
      <span>{message}</span>
      <Button size="compact" level="quiet" type="button" onClick={onRetry}>{t('common.retry')}</Button>
    </div>
  )
}

/** Sticks above the header so a broken chain cannot be missed. Dismiss hides
 *  it for this mount only; the verify cache still holds the result. */
export function BrokenChainBanner({ result, dismissed, onDismiss, t }: {
  result: FullVerifyResult | null
  dismissed: boolean
  onDismiss: () => void
  t: Translate
}): JSX.Element | null {
  if (!result || !result.brokenAtEventId || dismissed) return null
  return (
    <div
      data-testid="timeline-broken-chain-banner"
      role="alert"
      className="flex items-center gap-2 px-4 py-1.5 border-b border-redlog-danger/40 bg-redlog-danger/12 text-xs shrink-0"
    >
      <span className="text-redlog-danger font-mono">
        {t('timeline.brokenChain.banner', {
          brokenAtId: result.brokenAtEventId.slice(0, 8),
          walked: String(result.walked ?? 0)
        })}
      </span>
      <Button size="compact" level="quiet"
        onClick={onDismiss}
      >
        {t('timeline.brokenChain.dismiss')}
      </Button>
    </div>
  )
}

export interface FocusMeta { loading: boolean; truncated: boolean; unavailable: number; failed: boolean; excluded?: number }

/** Top-right badge while focus mode is on: how many events the chain holds,
 *  and what it could not include. */
export function FocusChainBadge({ size, active, meta, onExit, t }: {
  size: number
  active: boolean
  meta: FocusMeta
  onExit: () => void
  t: Translate
}): JSX.Element | null {
  if (!active && !meta.loading && !meta.failed) return null
  const settled = !meta.loading && !meta.failed
  return (
    <div
      data-testid="timeline-focus-badge"
      className="absolute z-40 flex items-center gap-2 px-2 py-1 rounded border border-cyan-500/50 bg-redlog-bg/95 text-xs font-mono shadow-lg"
      style={{ top: 6, right: 8 }}
    >
      <span className="text-cyan-300">
        {meta.loading
          ? t('timeline.focusChain.loading')
          : meta.failed
            ? t('timeline.focusChain.failed')
            : t('timeline.focusChain.badge', { count: size })}
        {settled && meta.unavailable > 0 ? ` · ${t('timeline.focusChain.unavailable', { count: meta.unavailable })}` : ''}
        {settled && meta.truncated ? ` · ${t('timeline.focusChain.truncated')}` : ''}
        {settled && (meta.excluded ?? 0) > 0 ? ` · ${t('timeline.focusChain.outsideFilter', { count: meta.excluded ?? 0 })}` : ''}
      </span>
      <button
        onClick={onExit}
        className="relative text-redlog-text-dim hover:text-redlog-text leading-none w-4 h-4 flex items-center justify-center rounded hover:bg-white/10 after:absolute after:-inset-1.5"
        title={t('timeline.focusChain.exit')}
        aria-label={t('timeline.focusChain.exit')}
      >×</button>
    </div>
  )
}

/** The `/` box. It dims events that do not match — it does not remove them,
 *  which is what the filter bar above does — so it is named a highlight. */
export function HighlightInput({ value, onChange, inputRef, onFocus, onBlur, t }: {
  value: string
  onChange: (v: string) => void
  inputRef: RefObject<HTMLInputElement | null>
  onFocus?: () => void
  onBlur?: () => void
  t: Translate
}): JSX.Element {
  return (
    <div className="relative flex items-center ml-2">
      <span className="absolute left-1.5 top-1/2 -translate-y-1/2 text-xs text-redlog-text-faint pointer-events-none font-mono">/</span>
      <input
        ref={inputRef}
        data-testid="timeline-search-input"
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={onFocus}
        onBlur={onBlur}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            if (value) { onChange(''); e.preventDefault() }
            else inputRef.current?.blur()
          }
        }}
        placeholder={t('timeline.search.placeholder')}
        title={t('timeline.search.hint')}
        aria-label={t('timeline.search.label')}
        className={`pl-5 pr-7 py-0.5 h-7 w-[220px] text-xs font-mono bg-redlog-surface/70 border border-dashed border-redlog-border rounded text-redlog-text placeholder:text-redlog-text-faint focus:border-redlog-accent/60 ${FIELD_FOCUS_RING}`}
      />
      {value && (
        <button
          onClick={() => onChange('')}
          title={t('timeline.search.clear')}
          aria-label={t('timeline.search.clear')}
          // The glyph stays 16px; the ::after widens what takes the click to
          // 28px (27 CSS px is ≈24 device px under body zoom 0.9).
          className="absolute right-1 top-1/2 -translate-y-1/2 text-redlog-text-dim hover:text-redlog-text leading-none w-4 h-4 flex items-center justify-center rounded hover:bg-white/10 after:absolute after:-inset-1.5"
        >×</button>
      )}
    </div>
  )
}
