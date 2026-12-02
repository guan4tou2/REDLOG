import { forwardRef } from 'react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'

// The four button levels (docs/UIUX-STANDARD.md §4), in one place.
//
// §1 originally said brand red may only draw text or a hairline, and only
// danger red may fill. That drew the line in the wrong place: it made the
// strongest control on the screen the weakest-looking one, and "Install the
// shell hook" — the single way out of the dashboard's main question — cannot
// be carried by an outline button.
//
// The line that actually works is verb versus state. A filled #d75f63
// "Create project" does not read as a warning, because it is a verb you can
// press; a filled #ff4d4f "IP exposed" does not read as a button, because it
// is reporting a state. So brand red fills command buttons and nothing else,
// while danger red fills wherever it needs to.
//
// One hard constraint follows, and it is the case where two reds five
// luminance units apart really would be indistinguishable: never put a filled
// primary and a filled danger in the same action row. That situation is a
// destructive dialog, which only ever holds Cancel and the destructive verb —
// and with "at most one primary per screen" and "one danger red app-wide", it
// does not arise. `ConfirmDialog` is asserted against it in the tests.

export type ButtonLevel = 'primary' | 'secondary' | 'quiet' | 'danger'

// `border` is here, not on the levels: a level that sets only a border COLOUR
// paints nothing, which is how the quiet button stayed invisible until hover —
// what looked like an edge was the hover fill. Every level now has a 1px box
// and chooses what colour it is.
const BASE =
  'inline-flex min-w-0 max-w-full items-center justify-center gap-1.5 rounded-lg font-medium border whitespace-normal [overflow-wrap:anywhere] ' +
  'transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ' +
  'focus-visible:ring-offset-redlog-bg disabled:opacity-40 disabled:cursor-not-allowed'

const LEVEL: Record<ButtonLevel, string> = {
  // The verb. At most one per screen (§4). Dark text, like every fill in this
  // palette — see the `on-*` tokens for why white fails on all of them.
  primary: 'border-transparent bg-redlog-accent text-redlog-on-accent hover:bg-redlog-accent-hover focus-visible:ring-redlog-accent/40',
  secondary: 'border-redlog-border bg-redlog-elevated text-redlog-text hover:bg-redlog-elevated-hover focus-visible:ring-redlog-text-dim/40',
  // Bordered, not bare. "Quiet" is about weight, not about whether the
  // operator can see where the control is: an unframed label gives no hit
  // area and no edge, so its target has to be guessed.
  quiet: 'border-redlog-border text-redlog-text-dim hover:text-redlog-text hover:bg-redlog-elevated aria-pressed:bg-redlog-elevated aria-pressed:text-redlog-text aria-pressed:border-redlog-text-dim focus-visible:ring-redlog-text-dim/40',
  // The only other fill in the system.
  danger: 'border-transparent bg-redlog-danger text-redlog-on-danger hover:bg-redlog-danger-hover focus-visible:ring-redlog-danger/40'
}

/** The title-bar strip. It is 40px tall, so its controls are 28px rather than
 *  the app's 34px — the same density exception the terminal strip has. What it
 *  is not is four different sizes, which is what happened while every button
 *  in it was written where it was used: a 24px export trigger beside a 26px
 *  browser toggle beside two icon buttons of a third height. */
export const TITLEBAR_CONTROL =
  'inline-flex items-center justify-center gap-1 h-7 px-2.5 rounded border text-xs font-medium ' +
  'transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ' +
  'focus-visible:ring-offset-redlog-bg disabled:opacity-50'

/** What can be clicked, for a control drawn at 24px or a little over.
 *
 *  The app renders at `body { zoom: 0.9 }`, so 24 CSS px is 21.6 on screen,
 *  under the 24 a pointer target should have (WCAG 2.5.8). This extends the
 *  clickable area 2px on every side (28 CSS px, 25.2 on screen) and moves
 *  nothing: the control is drawn where and as it was. The timeline's marks
 *  (MARK_HIT_PX) and the 20px bordered buttons (`after:-inset-1`) did the same
 *  by hand; the icon buttons, the status bar and the filter chips did not. */
export const HIT_AREA = 'relative after:absolute after:-inset-0.5'
/** The same for a control drawn at 20px. */
export const HIT_AREA_20 = 'relative after:absolute after:-inset-1'

/** Keyboard focus on a text field, select or textarea: the button's ring,
 *  outside the border (§25.4), in the accent. A border colour alone is not a
 *  focus indicator anyone can find on a dark field. */
export const FIELD_FOCUS_RING =
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-redlog-bg focus-visible:ring-redlog-accent/40'

/** Same box, sized for a single icon. */
export const TITLEBAR_ICON = TITLEBAR_CONTROL.replace('px-2.5', 'w-7 px-0')

export const SELECTED_CHIP = 'bg-redlog-elevated border-redlog-border text-redlog-text focus-visible:ring-redlog-accent/40'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  level?: ButtonLevel
  size?: 'normal' | 'compact'
  children: ReactNode
}

// forwardRef because a dialog focuses its confirm button, and a component that
// cannot be focused programmatically is one the shared geometry cannot reach.
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { level = 'secondary', size = 'normal', className = '', children, ...rest }, ref
) {
  return (
    <button ref={ref} className={`${BASE} ${size === 'compact' ? 'min-h-7 px-2 py-0.5 text-xs' : 'min-h-[var(--control-h)] px-4 py-0.5 text-sm'} ${LEVEL[level]} ${className}`} {...rest}>
      {children}
    </button>
  )
})
