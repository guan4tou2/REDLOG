import type { MouseEvent } from 'react'
import { useI18n } from '../i18n'
import { Button } from './Button'

/** UI v2 §3.3a: with two or more Feed rows selected, the context row is this
 *  bar. Pin and "Do not deliver" write, so a read-only project keeps them in
 *  place, disabled, with the reason; copying writes nothing and stays. Clear
 *  is the same as Esc at the selection's layer of the Esc stack. */
export function FeedBatchBar({ count, allPinned, readOnly, busy, onPin, onDeliver, onCopy, onClear }: {
  count: number
  /** Every selected row is in the basket: the action is Unpin. */
  allPinned: boolean
  readOnly: boolean
  /** A batch write is under way: the writing actions wait for it. */
  busy: boolean
  onPin: () => void
  onDeliver: (e: MouseEvent<HTMLButtonElement>) => void
  onCopy: () => void
  onClear: () => void
}): JSX.Element {
  const { t } = useI18n()
  const blocked = readOnly ? t('shell.readOnlyBlocked') : undefined
  return <div role="toolbar" data-testid="feed-batch-bar" aria-label={t('activity.batch.label', { count })} className="flex shrink-0 items-center gap-1">
    <span data-testid="feed-batch-count" className="shrink-0 px-1 text-xs text-redlog-text">{t('activity.batch.count', { count })}</span>
    <Button level="quiet" size="compact" data-testid="feed-batch-pin" disabled={readOnly || busy} title={blocked} onClick={onPin}>{t(allPinned ? 'pins.unpin' : 'pins.pin')}</Button>
    <Button level="quiet" size="compact" data-testid="feed-batch-deliver" aria-haspopup="menu" disabled={readOnly || busy} title={blocked} onClick={onDeliver}>{t('activity.menu.delivery')}</Button>
    <Button level="quiet" size="compact" data-testid="feed-batch-copy" onClick={onCopy}>{t('snippet.copy')}</Button>
    <Button level="quiet" size="compact" data-testid="feed-batch-clear" onClick={onClear}>{t('activity.batch.clear')}</Button>
  </div>
}
