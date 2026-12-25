// Turning a chosen profile file into a ProfileImportResult (#297). Kept apart
// from profile-import.ts because it needs yaml, which the renderer must not
// pull in.

import fs from 'fs'
import path from 'path'
import { loadYamlDocument } from './yaml-document'
import { resolveProfile, type ProfileImportResult } from './profile-import'

const firstLine = (e: unknown): string => String((e as Error)?.message ?? e).split('\n')[0]

/** A profile or a proxy's scope is a few kilobytes. Anything past this is not
 *  one, and is refused before it is read into memory. */
export const MAX_PROFILE_BYTES = 4 * 1024 * 1024

export function readProfileFile(filePath: string, opts: { scopeOnly?: boolean } = {}): ProfileImportResult {
  let raw: string
  try {
    if (fs.statSync(filePath).size > MAX_PROFILE_BYTES) return { status: 'failed', failure: { code: 'tooLarge', limit: MAX_PROFILE_BYTES } }
    raw = fs.readFileSync(filePath, 'utf-8')
  } catch (e) {
    return { status: 'failed', failure: { code: 'read', detail: firstLine(e) } }
  }
  let data: unknown
  try {
    data = path.extname(filePath).toLowerCase() === '.json'
      ? JSON.parse(raw)
      : loadYamlDocument(raw)
  } catch (e) {
    return { status: 'failed', failure: { code: 'parse', detail: firstLine(e) } }
  }
  const res = resolveProfile(data)
  // Where only a proxy's scope is taken (the Targets page merges it into the
  // rules), a RedLog profile is named, not merged: importing one replaces.
  if (opts.scopeOnly && res.ok && !res.profile.source) return { status: 'failed', failure: { code: 'notScope' } }
  return res.ok ? { status: 'imported', profile: res.profile } : { status: 'failed', failure: res.failure }
}
