import type { ReactNode } from 'react'

// The one row of page tabs (docs/UIUX-STANDARD.md §26.5: one implementation
// per concept). Evidence, Targets & Scope and the activity workspace each wrote
// their own: two drew their labels 4px in from the heading above, one did not,
// and only one answered Home and End.
//
// No horizontal padding: the first label starts at the heading's x and the
// line sits under the label alone. The ::after gives back the click area the
// padding was, 12px each side, which meets the next tab's.

export interface TabItem<T extends string> {
  id: T
  label: ReactNode
  /** The panel the tab shows, for `aria-controls`. */
  controls?: string
  /** Drawn after the label; told whether the tab is the selected one. */
  trailing?: (selected: boolean) => ReactNode
}

export function TabBar<T extends string>({ label, tabs, selected, onSelect, idPrefix, viewButtons = false, wrap = true, className = '' }: {
  /** Accessible name of the tab list. */
  label: string
  tabs: ReadonlyArray<TabItem<T>>
  selected: T
  onSelect: (id: T) => void
  /** Each tab's element id is `${idPrefix}-${id}`; arrow keys move focus by it. */
  idPrefix: string
  /** Mark each tab with `data-view-btn`, for tabs that stand for a sidebar view. */
  viewButtons?: boolean
  /** Layout only. */
  /** False keeps the tabs on one line (a short window's scrolling row, #360). */
  wrap?: boolean
  className?: string
}): JSX.Element {
  const move = (index: number, key: string): T | undefined => {
    const n = tabs.length
    if (key === 'ArrowRight') return tabs[(index + 1) % n].id
    if (key === 'ArrowLeft') return tabs[(index + n - 1) % n].id
    if (key === 'Home') return tabs[0].id
    if (key === 'End') return tabs[n - 1].id
    return undefined
  }
  return (
    <div role="tablist" aria-label={label} className={`flex ${wrap ? 'flex-wrap' : 'flex-nowrap'} gap-x-6 gap-y-1 ${className}`}>
      {tabs.map((tab, index) => {
        const isSelected = tab.id === selected
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`${idPrefix}-${tab.id}`}
            aria-controls={tab.controls}
            aria-selected={isSelected}
            tabIndex={isSelected ? 0 : -1}
            {...(viewButtons ? { 'data-view-btn': tab.id } : {})}
            onClick={() => onSelect(tab.id)}
            onKeyDown={(e) => {
              const next = move(index, e.key)
              if (next === undefined) return
              e.preventDefault()
              onSelect(next)
              document.getElementById(`${idPrefix}-${next}`)?.focus()
            }}
            className={`relative after:absolute after:inset-y-0 after:-inset-x-3 py-2 text-sm border-b-2 transition-colors duration-150 ease-out focus:outline-none focus-visible:ring-2 focus-visible:ring-redlog-accent ${isSelected ? 'border-redlog-accent text-redlog-text' : 'border-transparent text-redlog-text-dim hover:text-redlog-text'}`}
          >
            {tab.label}
            {tab.trailing?.(isSelected)}
          </button>
        )
      })}
    </div>
  )
}

/** A count after a tab's label. */
export function TabCount({ value, selected, testId }: { value: number; selected: boolean; testId?: string }): JSX.Element {
  return <span data-testid={testId} className={`ml-1.5 font-mono text-xs tabular-nums ${selected ? 'text-redlog-accent' : 'text-redlog-text-faint'}`}>{value}</span>
}
