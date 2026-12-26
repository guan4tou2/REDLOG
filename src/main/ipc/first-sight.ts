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
}

function createFirstSight(): FirstSight {
  const seen = new WeakMap<object, Map<string, Set<unknown>>>()
  app.prependListener('web-contents-created', (_event, contents) => {
    seen.set(contents, listenersByEvent(contents))
  })
  return { of: (contents) => seen.get(contents) }
}

export const firstSight: FirstSight = createFirstSight()
