/** What a launch that started says, for both launch buttons. #109: a browser
 *  RedLog cannot read is not "launched through proxy". A Firefox has no
 *  debugging pipe, so it says what is recorded; one that does not trust the
 *  capture CA says HTTPS pages will warn. */
export function launchedToast(r: { unrecorded?: boolean; reason?: string; caTrust?: string }): { key: string; level: 'success' | 'warning' } {
  if (r.unrecorded) return { key: 'browser.launchedUnrecorded', level: 'warning' }
  if (r.caTrust === 'no-certutil' || r.caTrust === 'failed') return { key: `browser.firefoxCa.${r.caTrust}`, level: 'warning' }
  if (r.reason === 'not_chromium') return { key: 'browser.launchedFirefox', level: 'success' }
  return { key: 'browser.launched', level: 'success' }
}

/** What a launch that did not start says. A known reason is translated; any
 *  other error is shown as it came. */
export function launchErrorText(r: { error?: string; code?: string; name?: string }, t: (key: string, vars?: Record<string, string | number>) => string): string {
  if (r.code) return t(`browser.launchError.${r.code}`, { name: r.name ?? '' })
  return r.error || t('browser.failed')
}
