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
