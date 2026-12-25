// Spec 073 FR-039: why an open was refused over a restored project's signing-key
// change. Electron keeps only an error's message across IPC, so the renderer
// recognises the refusal by this tag, as it does config-invalid.ts's. Kept out
// of signing-key-change.ts because the renderer cannot import a module that
// uses fs.

export const KEY_CHANGE_REFUSED_TAG = '[signing-key-change]'

/** `key-mismatch`: this computer's key is not the one the restore chose.
 *  `not-written`: the change row could not be written. */
export type KeyChangeRefusal = 'key-mismatch' | 'not-written'

export function keyChangeRefusalMessage(why: KeyChangeRefusal, detail: string): string {
  return `${KEY_CHANGE_REFUSED_TAG} ${why}: ${detail}`
}

/** The refusal a failed open's message names, or null when it is about
 *  something else. */
export function keyChangeRefusal(message: string): KeyChangeRefusal | null {
  const at = message.indexOf(KEY_CHANGE_REFUSED_TAG)
  if (at < 0) return null
  const rest = message.slice(at + KEY_CHANGE_REFUSED_TAG.length).trim()
  return rest.startsWith('key-mismatch') ? 'key-mismatch' : rest.startsWith('not-written') ? 'not-written' : null
}
