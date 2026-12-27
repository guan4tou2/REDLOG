import path from 'path'
import { resolveContainedFile } from '../core/contained-file'

/** Which file a `redlog-screenshot://` request may read: a regular file
 *  directly in the open project's screenshots/ folder, or the status to answer
 *  with. A symlink placed there used to be followed to whatever it named. */
export function screenshotRequestFile(requestUrl: string, projectDir: string): { file: string } | { status: 400 | 404 } {
  let basename: string
  try {
    const url = new URL(requestUrl)
    // Only the trailing path segment, so `redlog-screenshot://local/foo.jpg`
    // and `redlog-screenshot://foo.jpg` both resolve to <projectDir>/screenshots/foo.jpg.
    // Callers pass basename only; the hostname/segment ordering depends on how
    // Chromium normalises the URL (differs between platforms).
    const segments = decodeURIComponent(url.pathname).split('/').filter(Boolean)
    basename = segments[segments.length - 1] || decodeURIComponent(url.hostname || '')
  } catch {
    return { status: 400 }
  }
  if (!basename || basename.includes('..') || basename.includes('/') || basename.includes('\\')) return { status: 400 }
  // Missing, a link, or not a regular file: the same 404 a missing file gave.
  const file = resolveContainedFile(path.join(projectDir, 'screenshots'), basename)
  return file ? { file } : { status: 404 }
}

const SHA256 = /^[0-9a-f]{64}$/
/** The most a view's screenshot may be. */
export const VIEW_SCREENSHOT_MAX_BYTES = 64 * 1024 ** 2

/** In a bundle view (#315 B3, item 1): `redlog-screenshot://<sha256>` serves the
 *  image the view's resolver finds by that SHA-256 among the verified
 *  manifest's files, and nothing else. No name from the request or from a row
 *  is joined to a directory. Only PNG and JPEG bytes are served. */
export async function viewScreenshotResponse(requestUrl: string, resolve: (sha256: string) => Promise<Buffer | null>):
  Promise<{ body: Buffer; type: 'image/png' | 'image/jpeg' } | { status: 400 | 404 }> {
  let name: string
  try {
    const url = new URL(requestUrl)
    const segments = decodeURIComponent(url.pathname).split('/').filter(Boolean)
    name = (segments[segments.length - 1] || decodeURIComponent(url.hostname || '')).toLowerCase()
  } catch { return { status: 400 } }
  if (!SHA256.test(name)) return { status: 404 }
  const body = await resolve(name)
  if (!body) return { status: 404 }
  if (body.length >= 8 && body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { body, type: 'image/png' }
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return { body, type: 'image/jpeg' }
  return { status: 404 }
}
