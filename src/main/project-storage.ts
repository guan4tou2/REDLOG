import { statfs } from 'node:fs/promises'
import { dirname } from 'node:path'

/** A new installation may not have a projects directory yet. Read its
 * nearest existing parent without creating anything. Permission failures
 * say nothing about capacity on the volume holding the projects. */
export async function availableProjectBytes(dir: string): Promise<number | null> {
  try {
    const { bavail, bsize } = await statfs(dir)
    const bytes = bavail * bsize
    return bsize > 0 && bytes >= 0 && Number.isSafeInteger(bytes) ? bytes : null
  } catch (error) {
    const parent = dirname(dir)
    return (error as NodeJS.ErrnoException).code === 'ENOENT' && parent !== dir
      ? availableProjectBytes(parent) : null
  }
}
