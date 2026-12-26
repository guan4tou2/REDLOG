import { app } from 'electron'

/**
 * #315 gap 3: what each webContents held when Electron created it.
 *
 * This listener is on web-contents-created before any other code in main
 * can add one: the build keeps this module in a chunk of its own
 * (electron.vite.config.ts mainChunk), which out/main/index.js
 * requires second, right after sqlite-uri-env (which opens nothing) and
 * before every dependency (test/first-sight-entry.test.ts reads the built
 * entry to check). Otherwise the bundle would hoist every external require
 * above this module and a dependency's import-time code would run first. The
 * chunk needs nothing but `electron`, so this file imports nothing else.
 *
 * It records every listener the contents holds then (Electron's own, from
 * `_init`), and the gate's audit (`watchContents`) accepts those by
 * identity. What anything adds after, the window and the app included, is
 * checked against the gate's caps. The renderer-traffic events must hold no
 * listener at all, first sight included.
 *
 * The chunk order puts this listener on first, but it does not keep it first:
 * code that runs later can still `prependListener` on web-contents-created
 * and run before it. index.ts asks `isFirst()` when the app is ready, before
 * any window exists, and fails closed when the answer is no
 * (first-sight-guard.ts). A webContents the gate never saw here is itself a
 * finding (gate.ts).
 */
/** Every listener on every event of an emitter, by event name. */
export function listenersByEvent(wc: { eventNames(): Array<string | symbol>; listeners(event: string): Function[] }): Map<string, Set<unknown>> {
  const out = new Map<string, Set<unknown>>()
  for (const name of wc.eventNames()) out.set(String(name), new Set(wc.listeners(String(name))))
  return out
}

export interface FirstSight {
  /** The listeners a webContents held when it was created, by event name. */
  of(contents: object): ReadonlyMap<string, ReadonlySet<unknown>> | undefined
  /** Whether this module's listener is still the first on web-contents-created. */
  isFirst(): boolean
  /** How many listeners web-contents-created has now. */
  listenerCount(): number
}

function createFirstSight(): FirstSight {
  const seen = new WeakMap<object, Map<string, Set<unknown>>>()
  const record = (_event: unknown, contents: Electron.WebContents): void => {
    seen.set(contents, listenersByEvent(contents))
  }
  app.prependListener('web-contents-created', record)
  return {
    of: (contents) => seen.get(contents),
    isFirst: () => app.listeners('web-contents-created')[0] === record,
    listenerCount: () => app.listenerCount('web-contents-created')
  }
}

export const firstSight: FirstSight = createFirstSight()
