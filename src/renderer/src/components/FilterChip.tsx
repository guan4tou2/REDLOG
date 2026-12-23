import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { FIELD_FOCUS_RING, HIT_AREA, SELECTED_CHIP } from './Button'

// The one filter chip (docs/UIUX-STANDARD.md §4 "chip", §25.4, §26.5).
//
// The HTTP history's method and status buttons, the loot and screenshot type
// chips and the filter bar's toggles were five copies of one control in three
// shapes: one had no edge until it was chosen, one had no `aria-pressed`, two
// were pills. A chip is a choice that stays: a 1px edge always, `aria-pressed`
// always, and the selected state is `elevated` with the full border, not red.

export interface FilterChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-pressed'> {
  pressed: boolean
  /** Monospace label: methods, status classes, identifiers. */
  mono?: boolean
  children: ReactNode
}

export function FilterChip({ pressed, mono = false, className = '', children, ...rest }: FilterChipProps): JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={`${HIT_AREA} inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs transition-colors duration-150 ease-out ${FIELD_FOCUS_RING} ${mono ? 'font-mono' : ''} ${
        pressed ? SELECTED_CHIP : 'border-redlog-border-subtle text-redlog-text-dim hover:border-redlog-border hover:text-redlog-text hover:bg-redlog-elevated'
      } ${className}`}
      {...rest}
    >
      {children}
    </button>
  )
}
