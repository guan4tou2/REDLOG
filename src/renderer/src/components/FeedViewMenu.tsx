import { useCallback, useRef, useState } from 'react'
import { CaretDown, Check } from '@phosphor-icons/react'
import { useI18n } from '../i18n'
import { Button } from './Button'
import { AnchoredMenu, MENU_ITEM } from './AnchoredMenu'

export const FEED_VIEWS = ['activities', 'events', 'io'] as const
export type FeedView = typeof FEED_VIEWS[number]

/** The Feed is one list. Its other views are here, and the button names the
 *  one on screen only when it is not the list. */
export function FeedViewMenu({ value, onChange }: { value: FeedView; onChange: (view: FeedView) => void }): JSX.Element {
  const { t } = useI18n()
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return <>
    <Button ref={trigger} level="quiet" size="compact" data-testid="feed-view" data-view-mode={value}
      aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
      {value === 'activities' ? t('workspace.view') : t('workspace.viewNamed', { view: t(`workspace.reading.${value}`) })}
      <CaretDown size={14} aria-hidden />
    </Button>
    {open && trigger.current && (
      <AnchoredMenu trigger={trigger.current} onClose={close} align="start" testId="feed-view-menu">
        {(run) => FEED_VIEWS.map((view) => (
          <button key={view} type="button" role="menuitemradio" tabIndex={-1} aria-checked={value === view} data-testid={`feed-view-${view}`}
            className={MENU_ITEM} onClick={() => run(() => onChange(view))}>
            {t(`workspace.reading.${view}`)}
            <Check size={14} aria-hidden className={value === view ? '' : 'invisible'} />
          </button>
        ))}
      </AnchoredMenu>
    )}
  </>
}
