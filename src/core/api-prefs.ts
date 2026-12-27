/**
 * C3.2: the local API's port, as Settings holds it. It belongs to the machine,
 * not to a project: there is one API per machine, it starts before any project
 * opens, and the hooks, the CLI and the plugins of every project reach it at
 * the port `~/.redlog/api-port` names. So it lives beside the HUD's settings
 * (`~/.redlog/api-prefs.json`), and no project's config.yaml holds it.
 *
 * Only a port is kept. The API's address is not a setting: it is
 * API_BIND_HOST, always, and nothing read from this file reaches `listen` but
 * the number.
 */

/** The API's only address. */
export const API_BIND_HOST = '127.0.0.1'
export const DEFAULT_API_PORT = 6660
/** Below 1024 a port needs privileges on macOS and Linux. */
export const MIN_API_PORT = 1024
export const MAX_API_PORT = 65535

export interface ApiPrefs {
  /** The port the API asks for at start, and moves to when Settings changes
   *  it. At start a taken port gives a free one instead, as before; a move to
   *  a taken port is refused and the API stays where it was. */
  port: number
}

export const DEFAULT_API_PREFS: Readonly<ApiPrefs> = Object.freeze({ port: DEFAULT_API_PORT })

export function isApiPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= MIN_API_PORT && value <= MAX_API_PORT
}

/** The file's settings over the defaults. A port that is not a whole number in
 *  range, and any other key (a `host` included), is ignored. */
export function mergeApiPrefs(input: unknown): ApiPrefs {
  const out: ApiPrefs = { ...DEFAULT_API_PREFS }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out
  const port = (input as Record<string, unknown>).port
  if (isApiPort(port)) out.port = port
  return out
}

/** What Settings shows of the API. */
export interface LocalApiStatus {
  host: string
  /** Where the API answers now. */
  port: number
  /** Where it asks to be at start. Differs from `port` when that port was
   *  taken at start. */
  preferredPort: number
  minPort: number
  maxPort: number
}

/** What a move answers. `kept` is false when the API moved but the port could
 *  not be written for the next start, which then goes back to the old one. */
export type LocalApiMove =
  | { ok: true; port: number; kept: boolean; status: LocalApiStatus }
  | { ok: false; port: number; error: 'invalid-port' | 'in-use' | 'not-running' | 'failed'; status: LocalApiStatus }
