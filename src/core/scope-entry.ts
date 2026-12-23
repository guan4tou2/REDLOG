// The one grammar of a scope entry (Spec 037). An entry is valid when the
// canonical evaluator (core/scope-evaluator) can match it at all: a CIDR must
// contain its own network address, a wildcard must match its bare domain, an
// IP must match its own /32 or /128, and a host must match itself. Anything
// else — `10.0.0.0/33`, `999.1.1.1`, `host:8080`, a URL — would be stored as a
// rule that never fires, so it is reported instead of saved.
//
// Shared by the create card's pasted text (renderer/lib/scopeInput) and the
// Burp / Caido scope import (core/scope-import), so neither has a second one.

import { matchPattern } from './scope-evaluator'

// Hostname characters. matchPattern compares hosts as plain strings, so it
// accepts `a$b` matching itself; this only keeps such typos out of the list.
const HOST_RE = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*\.?$/i

export function isScopeEntry(entry: string): boolean {
  if (entry.startsWith('*.')) {
    const bare = entry.slice(2)
    return HOST_RE.test(bare) && matchPattern(bare, entry)
  }
  const slash = entry.indexOf('/')
  if (slash !== -1) return matchPattern(entry.slice(0, slash), entry)
  if (entry.includes(':')) return matchPattern(entry, `${entry}/128`)
  if (/^[\d.]+$/.test(entry)) return matchPattern(entry, `${entry}/32`)
  return HOST_RE.test(entry) && matchPattern(entry, entry)
}
