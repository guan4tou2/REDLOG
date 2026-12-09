import { operatorPiiReplacements } from './operator-pii'
import type { RedLogEvent } from './db/events'

// NDJSON (newline-delimited JSON) export — one event per line, the native shape
// for a shared log store (ELK / Filebeat / Logstash), where the full evidence
// bundle (report, verifier, sidecars) is the wrong artifact and a pretty-printed
// JSON array is not line-ingestable. The chain columns (hash / prev_hash)
// survive so integrity is still verifiable after ingestion, and an ISO
// `@timestamp` alias is added so the store's time field maps without a Logstash
// filter.
//
// The events are the ones `deliver` yielded: what leaves, and its masks, are
// decided there (Spec 077). This only serialises them.

export interface NdjsonExportOpts {
  /** Scrub identifiers that reveal the operator's real-world identity beyond
   *  their pseudonymous operator name — OS home path, account username, machine
   *  hostname — so a log shared into a multi-user store can't be traced past
   *  the pseudonym. Off by default: a single-operator export keeps attribution. */
  scrubOperatorPii?: boolean
}

/** One delivered event → one JSON line. Prepends `@timestamp` (ISO 8601 from the
 *  epoch-ms `timestamp`) for a log store's default time field. */
export function eventsToNdjson(events: RedLogEvent[], opts: NdjsonExportOpts = {}): string {
  const reps = opts.scrubOperatorPii ? operatorPiiReplacements() : []
  const out: string[] = []
  for (const e of events) {
    const withTs = { '@timestamp': new Date(e.timestamp).toISOString(), ...e }
    let line = JSON.stringify(withTs)
    for (const [re, rep] of reps) line = line.replace(re, rep)
    out.push(line)
  }
  return out.length ? out.join('\n') + '\n' : ''
}
