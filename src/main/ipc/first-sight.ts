import { app } from 'electron'
import { listenersByEvent } from './gate'

/**
 * #315 gap 3: what each webContents held when Electron created it.
 *
 * index.ts imports this first, before any other module, so this listener is
 * on web-contents-created ahead of any that another module adds at import
 * time with `app.on`. It runs first, records every listener the contents
 * holds then (Electron's own, from `_init`), and the gate's audit
 * (`watchContents`) accepts those by identity. What anything adds after,
 * the window and the app included, is checked against the gate's caps.
 *
 * A module that `prependListener`s on web-contents-created at import time
 * still runs before this one; whatever it adds is then taken as Electron's.
 * The gate pins the renderer-traffic events to no listener at all, so that
 * matters only for the other events, which it caps.
 */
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
