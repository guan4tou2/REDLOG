// #315 revision 3, gap 1: the names a bundle's files may have. Checked on each
// path component before anything of that name is opened or written.

// Device names Windows opens instead of a file, with or without an extension.
// COM and LPT include the superscript digits 1 to 3, which Windows also maps.
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(\..*)?$/iu
// C0 and C1 controls, and the separators a component may not hold.
const FORBIDDEN = /[\u0000-\u001f\u007f-\u009f:\\/]/u

/** Why one path component is refused, or null when it may be used. */
export function componentProblem(name: string): string | null {
  if (name === '' || name === '.' || name === '..') return 'an empty, "." or ".." component'
  if (FORBIDDEN.test(name)) return 'a control character, ":", "\\" or "/"'
  if (/[. ]$/.test(name)) return 'a trailing dot or space'
  if (RESERVED.test(name)) return 'a Windows reserved name'
  if (name !== name.normalize('NFC')) return 'a name that is not in Unicode normal form C'
  if (Buffer.byteLength(name) > 255) return 'a component longer than 255 bytes'
  if (!name.isWellFormed()) return 'a lone surrogate'
  return null
}

/** Why a relative path (forward slashes) is refused, or null. */
export function relativePathProblem(rel: string, maxDepth: number): string | null {
  if (rel === '') return 'an empty path'
  if (rel.startsWith('/') || /^[a-z]:/i.test(rel)) return 'an absolute path or a drive letter'
  const parts = rel.split('/')
  if (parts.length > maxDepth + 1) return `more than ${maxDepth} folder levels`
  for (const p of parts) {
    const problem = componentProblem(p)
    if (problem) return problem
  }
  return null
}

/** Two names that one of the file systems RedLog runs on would treat as the
 *  same file: compared after NFD and NFC, and case folding. */
export function collisionKey(rel: string): string {
  return rel.normalize('NFD').toUpperCase().toLowerCase().normalize('NFC')
}
