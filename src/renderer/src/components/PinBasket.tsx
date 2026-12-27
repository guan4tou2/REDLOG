import { FileArrowDown, PushPin, PushPinSlash } from '@phosphor-icons/react'
import { Button } from './Button'
import { useI18n } from '../i18n'
import { OPEN_EXPORT_EVENT } from '../lib/exportScope'
import { pinDisplay, PINNED_EXPORT_SOURCE } from '../lib/pinBasket'

// The evidence basket's controls (UI v2 spec sections 9.3 and 13.1). They hold
// no state and assume no layout: the caller reads the basket store
// (lib/pinBasket.ts) and places them, so the v2 shell can put the count chip
// in its context row and the toggle on a row or in the selection bar.

/** Pin or unpin one row, or the selection. Disabled, with the reason as its
 *  hint, in a read-only project. A pinned row the operator marked "do not
 *  deliver" says so: the mark wins over the pin. */
export function PinToggle({ pinned, doNotDeliver = false, readOnly = false, busy = false, onToggle }: {
  pinned: boolean; doNotDeliver?: boolean; readOnly?: boolean; busy?: boolean; onToggle: () => void
}): JSX.Element {
  const { t } = useI18n()
  const shown = pinDisplay(pinned, doNotDeliver)
  const label = t(pinned ? 'pins.unpin' : 'pins.pin')
  return (
    <Button size="compact" level="quiet" type="button" data-testid="pin-toggle" data-pin-state={shown}
      aria-pressed={pinned} disabled={readOnly || busy}
      title={readOnly ? t('shell.readOnlyBlocked') : shown === 'pinned-not-delivered' ? t('pins.notDeliveredHint') : label}
      onClick={onToggle}>
      {pinned ? <PushPinSlash size={14} aria-hidden className="mr-1 inline" /> : <PushPin size={14} aria-hidden className="mr-1 inline" />}
      {shown === 'pinned-not-delivered' ? t('pins.notDelivered') : label}
    </Button>
  )
}

/** "Pinned N": the basket's count, and the filter that shows only the
 *  pinned rows when `active`. What the filter does is the caller's. */
export function PinnedCount({ count, active, loading = false, error = false, onToggle }: {
  count: number; active: boolean; loading?: boolean; error?: boolean; onToggle: () => void
}): JSX.Element {
  const { t } = useI18n()
  const text = loading ? t('pins.loading') : error ? t('pins.loadFailed') : t('pins.count', { n: count })
  return (
    <Button size="compact" level="quiet" type="button" data-testid="pinned-count" aria-pressed={active}
      disabled={loading || error || (count === 0 && !active)} title={t('pins.countHint')} onClick={onToggle}>
      <PushPin size={14} aria-hidden className="mr-1 inline" />{text}
    </Button>
  )
}

/** Opens the export dialog on the basket: its ids as an explicit pick, with
 *  the same preview, masking and withholding as every export. */
export function ExportPinned({ count, disabled = false }: { count: number; disabled?: boolean }): JSX.Element {
  const { t } = useI18n()
  return (
    <Button size="compact" level="quiet" type="button" data-testid="export-pinned" disabled={disabled || count === 0}
      title={t(count === 0 ? 'pins.exportEmpty' : 'pins.exportHint')}
      onClick={() => window.dispatchEvent(new CustomEvent(OPEN_EXPORT_EVENT, { detail: { source: PINNED_EXPORT_SOURCE } }))}>
      <FileArrowDown size={14} aria-hidden className="mr-1 inline" />{t('pins.export')}
    </Button>
  )
}
