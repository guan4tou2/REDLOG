// C3.2(a) PR B2c: what the renderer knows about an open bundle view. One
// provider per open project reads the view's banner facts and stubs once;
// outside a view both are null, and every consumer renders as it always has.
//
// Every string here came from the bundle through main's bundleText. It is
// rendered as text, never as HTML (#315 gap 5).

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { BundleViewInfo } from '../../../main/ipc/bundle-view'
import type { WithheldStub } from '../../../core/bundle-import/view-marks'

export type InexactReason = 'integer-beyond-2^53' | 'lone-surrogate'

export interface BundleViewState {
  /** The open view, or null when the open project is not one. */
  info: BundleViewInfo | null
  /** The view's stubs by the row they follow (Timeline rows, #315 B2). */
  withheldAfter: ReadonlyMap<string, readonly WithheldStub[]>
  /** Every stub in the view, the listed ones and the rest. */
  withheldTotal: number
}

const EMPTY: BundleViewState = { info: null, withheldAfter: new Map(), withheldTotal: 0 }
const BundleViewContext = createContext<BundleViewState>(EMPTY)

export function BundleViewProvider({ projectId, children }: { projectId: string; children: ReactNode }): JSX.Element {
  const [state, setState] = useState<BundleViewState>(EMPTY)
  useEffect(() => {
    let alive = true
    setState(EMPTY)
    const api = window.redlog?.bundleView
    if (!api?.info) return
    void (async () => {
      const info = await api.info().catch(() => null)
      if (!alive || !info) return
      const withheld = await api.withheld().catch(() => ({ stubs: [], total: 0 }))
      if (!alive) return
      const after = new Map<string, WithheldStub[]>()
      for (const s of withheld.stubs) {
        if (s.after === null) continue
        const list = after.get(s.after) ?? []
        list.push(s)
        after.set(s.after, list)
      }
      setState({ info, withheldAfter: after, withheldTotal: withheld.total })
    })()
    return () => { alive = false }
  }, [projectId])
  return <BundleViewContext.Provider value={state}>{children}</BundleViewContext.Provider>
}

export function useBundleView(): BundleViewState {
  return useContext(BundleViewContext)
}

/** `view` while a bundle view is open, its children otherwise. */
export function InBundleView({ view, children }: { view: ReactNode; children: ReactNode }): JSX.Element {
  return <>{useBundleView().info ? view : children}</>
}

/** The flagged values of one row of the open view (#315 B1): empty outside
 *  a view, for a row with none, and while the answer is pending. */
export function useInexact(eventId: string | null | undefined): readonly InexactReason[] {
  const { info } = useBundleView()
  const [reasons, setReasons] = useState<{ id: string; reasons: readonly InexactReason[] } | null>(null)
  useEffect(() => {
    if (!info || !eventId) return
    let alive = true
    window.redlog.bundleView.inexact([eventId])
      .then((map) => { if (alive) setReasons({ id: eventId, reasons: map[eventId] ?? [] }) })
      .catch(() => { if (alive) setReasons({ id: eventId, reasons: [] }) })
    return () => { alive = false }
  }, [info, eventId])
  return useMemo(() => (reasons && reasons.id === eventId ? reasons.reasons : []), [reasons, eventId])
}
