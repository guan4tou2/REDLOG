import { useEffect, useMemo, useState } from 'react'
import { parseQuery } from '../../../core/query/contract'

/** Spec 038 US3: the filter box read by the query contract, debounced so a held
 *  key or a fast typist does not query per character. `queryKey` names the
 *  parse together with the shared filter it is asked under; null while the
 *  box is empty or unparsable. */
export function useParsedQuery(filterQuery: string, filterKey: string) {
  const [filterQueryDebounced, setFilterQueryDebounced] = useState(filterQuery)
  useEffect(() => {
    const id = window.setTimeout(() => setFilterQueryDebounced(filterQuery), 120)
    return () => window.clearTimeout(id)
  }, [filterQuery])
  const parseOutcome = useMemo(
    () => (filterQueryDebounced.trim() ? parseQuery(filterQueryDebounced) : null),
    [filterQueryDebounced]
  )
  const parsedQuery = parseOutcome?.ok ? parseOutcome.parsed : null
  const queryKey = parsedQuery ? `${JSON.stringify(parsedQuery)}|${filterKey}` : null
  return { parseOutcome, parsedQuery, queryKey }
}
