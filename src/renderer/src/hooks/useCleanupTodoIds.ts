import { useEffect, useState } from 'react'

const EMPTY: ReadonlySet<string> = new Set()
/** The main process answers at most this many ids per call (event-queries
 *  CLEANUP_TODO_IDS_MAX). */
const PER_CALL = 500

/** UI v2 §13.7: which of these rows are cleanup to-dos, for the 「事後清理」
 *  label. The main process decides from the stored rows; this only asks. A row
 *  keeps its type for good (a type is never amended), so a failed read shows
 *  no label rather than a wrong one. */
export function useCleanupTodoIds(projectId: string | undefined, ids: readonly string[]): ReadonlySet<string> {
  const [state, setState] = useState<{ projectId: string; todos: ReadonlySet<string> } | null>(null)

  useEffect(() => {
    if (!projectId || ids.length === 0 || !window.redlog.events?.cleanupTodoIds) { setState(null); return }
    let current = true
    const chunks: string[][] = []
    for (let i = 0; i < ids.length; i += PER_CALL) chunks.push(ids.slice(i, i + PER_CALL))
    void Promise.all(chunks.map(chunk => window.redlog.events.cleanupTodoIds(chunk)))
      .then(answers => { if (current) setState({ projectId, todos: new Set(answers.flat()) }) })
      .catch(() => { if (current) setState(null) })
    return () => { current = false }
  }, [projectId, ids])

  return state && state.projectId === projectId ? state.todos : EMPTY
}
