import type { ReactNode, RefObject } from 'react'
import type { PanelSize } from '../../hooks/usePanelHeight'

type T = (key: string, vars?: Record<string, string | number>) => string

/** #179: the Timeline's detail pane: a drag strip on the edge it grows from,
 *  and the scrolling body that holds the inspector. Its size is drag-resizable
 *  and persisted; before a drag it falls back to `max-h-[45vh]` (bottom) or
 *  440px (right). */
export function TimelineDetailPane({ layout, panel, panelRef, children, t }: {
  layout: 'bottom' | 'right'
  panel: PanelSize
  panelRef: RefObject<HTMLDivElement | null>
  children: ReactNode
  t: T
}): JSX.Element {
  return (
    <>
      {/* 4px hit strip on the edge the pane grows from. */}
      <div
        data-testid="timeline-detail-resize"
        className={`shrink-0 bg-redlog-elevated/50 hover:bg-redlog-accent/40 transition-colors relative ${
          layout === 'bottom' ? 'h-1 cursor-row-resize' : 'w-1 cursor-col-resize'
        }`}
        title={t('timeline.resizeDetailPanel')}
        onMouseDown={(e) => {
          const box = panelRef.current?.getBoundingClientRect()
          panel.beginResize(e, layout === 'bottom' ? box?.height ?? 320 : box?.width ?? 440)
        }}
        onDoubleClick={panel.reset}
      >
        <div className={`absolute rounded bg-redlog-elevated-hover/50 pointer-events-none ${
          layout === 'bottom'
            ? 'left-1/2 top-0 -translate-x-1/2 h-1 w-8'
            : 'top-1/2 left-0 -translate-y-1/2 w-1 h-8'
        }`} />
      </div>
    <div
      ref={panelRef}
      data-testid="timeline-detail-body"
      className={`border-redlog-border/50 px-4 pb-3 bg-redlog-surface/80 overflow-y-auto ${
        layout === 'bottom'
          ? `shrink border-t min-h-[calc(var(--timeline-detail-header-height,0px)+1px)] ${panel.px == null ? 'max-h-[45vh]' : ''}`
          : 'shrink-0 border-l h-full'
      }`}
      style={panel.px == null
        ? (layout === 'right' ? { width: 440 } : undefined)
        : (layout === 'bottom' ? { height: panel.px } : { width: panel.px })}
    >
      {children}
    </div>
    </>
  )
}
