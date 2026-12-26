import type { LucideIcon } from 'lucide-react'
import { Button } from './Button'
import { ariaKeys, Kbd } from './Kbd'
import { PROSE_WIDTH } from '../lib/pageLayout'

// The empty state, in three parts (docs/UIUX-STANDARD.md §5.4).
//
// Every empty view in the app was a grey circle and two lines of grey text
// with no way out — "Screenshots will appear here when captured" tells an
// operator nothing they had not already worked out from the empty screen.
// §5.4 asks for three things, and the third is the one that was always
// missing:
//
//   what will appear here      so the view has a purpose before it has content
//   why there is nothing yet   the actual reason, not a restatement of "empty"
//   one button                 the next step, taken from here
//
// The `why` is the part worth writing carefully. "No screenshots yet" is the
// observation the operator just made themselves; "periodic capture is off and
// you have not taken one manually" is the reason, and it implies the fix.

export interface EmptyStateProps {
  icon: LucideIcon
  /** What will show up here, once there is something. */
  title: string
  /** Why there is nothing right now. The specific cause, not "it is empty". */
  reason: string
  /** The one next step. Omitted only when there genuinely isn't one.
   *  `secondary` when the page around it already has its primary (§4). */
  action?: { label: string; onClick: () => void; level?: 'primary' | 'secondary'
    /** B9: the Electron accelerator that does the same from anywhere, drawn
     *  in the button so the key is learned where the action is taken. */
    accelerator?: string
    /** Kept in place but not usable (an archived project, UI v2 §10.2);
     *  `hint` says why. */
    disabled?: boolean; hint?: string }
  /** A second, quieter route — usually "turn on the thing that fills this". */
  secondary?: { label: string; onClick: () => void }
}

export function EmptyState({
  icon: Icon, title, reason, action, secondary
}: EmptyStateProps): JSX.Element {
  return (
    <div className="flex flex-col items-center text-center [overflow-wrap:anywhere] py-10 px-6 gap-3">
      <Icon size={24} strokeWidth={1.5} aria-hidden className="text-redlog-text-faint" />
      {/* An empty state is the whole screen, so it takes screen-title weight
          rather than the size a list row would use — 19px/15px, not 15px/13px.
          Sized down, it reads as a caption for content that is not there. */}
      <h2 className="text-lg font-semibold text-redlog-text text-balance">{title}</h2>
      <p className={`text-sm text-redlog-text-dim leading-relaxed text-pretty ${PROSE_WIDTH}`}>
        {reason}
      </p>
      {(action || secondary) && (
        <div className="flex flex-wrap justify-center items-center max-w-full gap-3 mt-1">
          {/* §4's primary: the only action on the screen, so it is the primary
              one by definition. It used to copy the level's styles by hand,
              which is how a design system drifts. */}
          {action && (
            <Button level={action.level ?? 'primary'} onClick={action.onClick}
              disabled={action.disabled} title={action.hint}
              aria-keyshortcuts={action.accelerator ? ariaKeys(action.accelerator) : undefined}>
              {action.label}
              {action.accelerator && <Kbd accelerator={action.accelerator} className="ml-2 border-current/30 text-current opacity-70" />}
            </Button>
          )}
          {secondary && (
            <Button level="quiet" onClick={secondary.onClick}>{secondary.label}</Button>
          )}
        </div>
      )}
    </div>
  )
}
