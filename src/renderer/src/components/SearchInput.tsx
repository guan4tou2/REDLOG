import { forwardRef } from 'react'
import type { InputHTMLAttributes } from 'react'
import { MagnifyingGlass } from '@phosphor-icons/react'
import { FIELD_FOCUS_RING } from './Button'

// The one in-page search field (docs/UIUX-STANDARD.md §4 "輸入框", §26.5).
//
// The activity page, the loot list, the screenshots and the HTTP history each
// drew their own: two background colours, three heights, a red focus border
// on two and the accent on one, an icon on three. One field: `elevated`, the
// standard border, the accent ring outside it, the magnifier always.
//
// Escape clears a filled field first, then takes focus out of it
// (data-escape-clears, lib/escapeStack.ts, spec §12.3 step 4).
//
// `compact` is the 28px toolbar height, beside compact buttons and chips;
// `normal` is the 34px control height, for a page's main search.

export interface SearchInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size' | 'onChange'> {
  value: string
  onChange: (value: string) => void
  /** Accessible name; the placeholder is not one. */
  label: string
  size?: 'compact' | 'normal'
  /** Width and layout of the field's box. */
  className?: string
}

export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  { value, onChange, label, size = 'compact', className = '', type = 'search', ...rest }, ref
) {
  const compact = size === 'compact'
  return (
    <label className={`relative block min-w-0 ${className}`}>
      <span className="sr-only">{label}</span>
      <MagnifyingGlass size={16} aria-hidden className={`pointer-events-none absolute top-1/2 -translate-y-1/2 text-redlog-text-faint ${compact ? 'left-2' : 'left-2.5'}`} />
      <input
        ref={ref}
        type={type}
        data-escape-clears=""
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`w-full min-w-0 rounded border border-redlog-border bg-redlog-elevated text-redlog-text placeholder-redlog-muted focus:border-redlog-accent ${FIELD_FOCUS_RING} ${
          compact ? 'h-7 pl-7 pr-2 text-xs' : 'h-[var(--control-h)] pl-8 pr-3 text-sm'
        }`}
        {...rest}
      />
    </label>
  )
})
