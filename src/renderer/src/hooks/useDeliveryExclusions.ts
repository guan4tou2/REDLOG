import { useEffect, useState } from 'react'

const EMPTY: ReadonlySet<string> = new Set()

export function useDeliveryExclusions(projectId: string | undefined, ids: string[], revision = 0): ReadonlySet<string> {
  const [state, setState] = useState<{ projectId: string; excluded: ReadonlySet<string> } | null>(null)

  useEffect(() => {
    if (!projectId || ids.length === 0 || !window.redlog.delivery?.activitySelection) return
    let current = true
    void window.redlog.delivery.activitySelection(projectId, ids)
      .then(status => { if (current) setState({ projectId, excluded: new Set(status?.excludedIds) }) })
      .catch(() => { if (current) setState(null) })
    return () => { current = false }
  }, [projectId, ids, revision])

  return state && state.projectId === projectId ? state.excluded : EMPTY
}
