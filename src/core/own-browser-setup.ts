// Path B: the operator's own browser, pointed at RedLog's proxy by the
// operator. RedLog never opens, locks or edits that browser's profile (#109),
// so what it offers is the values to type, and a filter for the traffic the
// browser sends on its own account.

/** Where each value goes, in the client the operator picked. `field` and
 *  a `value` that starts with `value.` are i18n keys under
 *  `settings.ownBrowser.`; any other value is shown as it is. */
export type ProxyClient = 'foxyproxy' | 'switchyomega' | 'firefox'
export interface ProxyField { field: string; value: string; copy: boolean }

export const PROXY_CLIENTS: readonly ProxyClient[] = Object.freeze(['foxyproxy', 'switchyomega', 'firefox'])

export function proxyFields(client: ProxyClient, listener: { host: string; port: number }): ProxyField[] {
  const host = { value: listener.host, copy: true }
  const port = { value: String(listener.port), copy: true }
  switch (client) {
    case 'foxyproxy':
      return [
        { field: 'field.type', value: 'HTTP', copy: false },
        { field: 'field.hostname', ...host },
        { field: 'field.port', ...port }
      ]
    case 'switchyomega':
      return [
        { field: 'field.profileType', value: 'Proxy Profile', copy: false },
        { field: 'field.protocol', value: 'HTTP', copy: false },
        { field: 'field.server', ...host },
        { field: 'field.port', ...port }
      ]
    case 'firefox':
      return [
        { field: 'field.httpProxy', ...host },
        { field: 'field.port', ...port },
        { field: 'field.alsoHttps', value: 'value.checked', copy: false },
        { field: 'field.noProxyFor', value: 'value.empty', copy: false }
      ]
  }
}

/** `http://127.0.0.1:6661` as host and port; null for anything else. */
export function listenerParts(url: string | null | undefined): { host: string; port: number } | null {
  if (!url) return null
  try {
    const u = new URL(url)
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80))
    return u.hostname && Number.isInteger(port) ? { host: u.hostname.replace(/^\[|\]$/g, ''), port } : null
  } catch { return null }
}

/** #38: what a browser sends on its own account, with no page asking for
 *  it. RedLog's own browser is started with switches that stop most of it;
 *  an operator's own browser is not, so these hosts are marked personal:
 *  recorded, hidden by default, and left out of exports (export-attachments'
 *  `personal-domain`). A host the scope names
 *  is still in scope, since inclusion wins over the personal list. */
export const BROWSER_BACKGROUND_RULES: readonly string[] = Object.freeze([
  // Chrome and Chromium (#38, #182 measured these through the proxy).
  'content-autofill.googleapis.com',
  'optimizationguide-pa.googleapis.com',
  'update.googleapis.com',
  'safebrowsing.googleapis.com',
  'clients2.google.com',
  'clients4.google.com',
  'android.clients.google.com',
  // Edge.
  'config.edge.skype.com',
  'nav.smartscreen.microsoft.com',
  // Firefox.
  'incoming.telemetry.mozilla.org',
  'firefox.settings.services.mozilla.com',
  'content-signature-2.cdn.mozilla.net',
  'aus5.mozilla.org',
  'push.services.mozilla.com',
  'detectportal.firefox.com',
  'shavar.services.mozilla.com'
])

export function hasBackgroundRules(personal: readonly string[] | undefined): boolean {
  return BROWSER_BACKGROUND_RULES.every((r) => (personal ?? []).includes(r))
}

/** Turn the filter on or off. On appends only the rules not already in the
 *  list and remembers which ones it appended; off takes out only those. A
 *  host the operator put in the list stays, whichever way it is switched. */
export function withBackgroundRules(
  personal: readonly string[] | undefined,
  added: readonly string[] | undefined,
  on: boolean
): { personalDomains: string[]; backgroundRulesAdded: string[] } {
  const list = [...(personal ?? [])]
  const ours = (added ?? []).filter((r) => BROWSER_BACKGROUND_RULES.includes(r))
  if (!on) return { personalDomains: list.filter((r) => !ours.includes(r)), backgroundRulesAdded: [] }
  const missing = BROWSER_BACKGROUND_RULES.filter((r) => !list.includes(r))
  return { personalDomains: [...list, ...missing], backgroundRulesAdded: [...ours.filter((r) => list.includes(r)), ...missing] }
}
