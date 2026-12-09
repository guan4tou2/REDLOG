// How much text a marker holds. The HUD form has always cut a title at 200
// characters and notes at 10 000 (main/ipc/markers.ts, hudMarkerFields); the
// app's own marker dialog and the API stored whatever they were sent, so a
// 1 MiB title went into the chain. One limit for every door.

export const MARKER_TITLE_MAX = 200
export const MARKER_NOTES_MAX = 10_000

/** The text fields of a marker that carry operator-written text. The ingest door
 *  scans them for a marker, so a secret in them gets spans and can be masked for
 *  export; a writer that calls `insertEvent` directly (the HUD form,
 *  `amendMarker`) must call `redactFields` over them itself. */
export const MARKER_TEXT_FIELDS = ['title', 'notes', 'url'] as const

/** A marker text field: strings are cut to `max`, anything else is dropped. */
export function capMarkerText(value: unknown, max: number): string | undefined {
  return typeof value === 'string' ? value.slice(0, max) : undefined
}
