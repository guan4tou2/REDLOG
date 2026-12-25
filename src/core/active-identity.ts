import fs from 'node:fs'
import path from 'node:path'
import { mkdirPrivate, writePrivateFileAtomic } from './private-fs'

// ~/.redlog/active-identity.json: which project and operator the shell hooks
// and the HTTP addon stamp what they capture with. Every hook reads it on every
// event (shell-common.sh), and the spool keeps whatever it said.

export interface ActiveIdentity { engagementId: string; operatorId: string }

/** Rewrite the identity file so that a reader finds the old identity or the new
 *  one, never part of either (Spec 071 FR-013). Throws when it could not be
 *  written; the old file is then untouched. */
export function writeActiveIdentity(file: string, { engagementId, operatorId }: ActiveIdentity): void {
  mkdirPrivate(path.dirname(file))
  writePrivateFileAtomic(file, JSON.stringify({ engagementId, operatorId }))
}

// ~/.redlog/container: the identity again, in a directory that holds nothing
// else, for a container to bind-mount read-only (docs/container-capture.md).
//
// A container cannot mount ~/.redlog: the API token, the signing keys and the
// projects are there. It cannot mount the file on its own either: the file is
// replaced by a rename, and on Linux a bind mount of a single file keeps the
// inode it was given. That container went on reading the project that was open
// when it started, after a switch and after the project closed, and stamped
// its commands for it; they were written there the next time it opened. A
// directory mount sees the new file and sees it go.
//
// `pending/` is an empty mount point. The container mounts ~/.redlog/pending
// over it: Docker cannot make the directory itself inside a read-only mount.

/** The directory a container mounts read-only as its `~/.redlog`. */
export function containerShareDirectory(redlogDir: string): string {
  return path.join(redlogDir, 'container')
}

/** Mirror the identity into the container share. Same write as the main file:
 *  a reader finds the old identity or the new one. Throws when it could not be
 *  written. */
export function writeContainerIdentity(redlogDir: string, identity: ActiveIdentity): void {
  const dir = containerShareDirectory(redlogDir)
  mkdirPrivate(path.join(dir, 'pending'))
  writeActiveIdentity(path.join(dir, 'active-identity.json'), identity)
}

/** Remove the mirror: no project is open, so a container's hook finds no
 *  identity and keeps nothing. The directory and its mount point stay, so a
 *  running container's mounts stay valid. */
export function clearContainerIdentity(redlogDir: string): void {
  try { fs.unlinkSync(path.join(containerShareDirectory(redlogDir), 'active-identity.json')) } catch { /* already gone */ }
}
