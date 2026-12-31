import os from 'node:os'
import type { RedLogConfig } from '../config'
import type { ExportSnapshot } from '../export-plan'
import { readBodyForDelivery, type BodyRef } from '../http-body-store'
import { operatorPiiReplacements, scrubOperatorPii } from './pii'
import { pluginDeliveryLiterals } from '../redaction'
import { BODY_REF_FOR } from './body-refs'
import type { DeliveryMask } from './deliver'
import { lootValuesAt } from './loot-values'
import type { ObserveFileRedaction } from './redaction-preview'
import { deliveryRedactionPolicy, redactForDelivery, type DeliveryRedactionPolicy } from './redact'

/** Fields stored in the body store as text. True denotes the body envelope. */
const TEXT_FIELDS: Readonly<Record<string, boolean>> = {
  request_body: true, response_body: true, ws_body: true, tcp_body: true,
  output_body: true, output: false, stdout: false, stderr: false
}

// The relay stores one chunk of terminal output twice: the cleaned text in
// `stdout`/`stderr`, and the same bytes raw in `output_body`, which ingest
// always moves to the body store as base64. The raw copy cannot be masked in
// place, so its reference leaves the row whenever those bytes, or the text
// beside them, hold something the engine replaces. Without this the list
// showed masked text and `/api/http-body/<sha>` still served the original.
const TERMINAL_TEXT: Readonly<Record<string, true>> = { output: true, stdout: true, stderr: true }
const RAW_TERMINAL_REF = 'output_body_ref'

const operatorPii = () => ({ home: os.homedir(), user: os.userInfo().username, host: os.hostname() })

/** The policy `fileDeliveryMask` masks rows with, for content that is not a
 *  row: the AI transcripts an export carries by approval (Spec 080) are
 *  masked by the same rules, values and literals as the rows beside them. */
export function fileDeliveryPolicy(
  config: RedLogConfig, snapshot: ExportSnapshot, scrubPii: boolean, pluginLiterals: readonly string[] = pluginDeliveryLiterals()
): DeliveryRedactionPolicy {
  return deliveryRedactionPolicy({
    denylist: [...config.redaction.denylist, ...pluginLiterals],
    lootValues: lootValuesAt(snapshot).values,
    pii: scrubPii ? operatorPii() : undefined
  })
}

/** Compile once per snapshot walk. Keep inputs in the process/worker, out of
 * the plan, manifest and evidence records. Every format, the bundle included
 * (Spec 077 FR-051): the bundle declares what this replaced (FR-053). */
export function fileDeliveryMask(
  config: RedLogConfig, snapshot: ExportSnapshot, scrubPii: boolean,
  pluginLiterals: readonly string[] = pluginDeliveryLiterals(), observe?: ObserveFileRedaction
): DeliveryMask {
  const pii = scrubPii ? operatorPii() : undefined
  const piiReplacements = pii ? operatorPiiReplacements(pii) : []
  const policy = fileDeliveryPolicy(config, snapshot, scrubPii, pluginLiterals)
  return storedBodyDeliveryMask(policy, readBodyForDelivery, piiReplacements, observe)
}

/** The row mask of `fileDeliveryMask`, given the policy and where saved bodies
 *  are read from: the project's body store for a live export, the imported
 *  copy for a bundle re-export (C3.2 B2d-3). `readBody` returns the body as
 *  its ref encodes it, null when it is not there, and throws when the bytes
 *  are not the ref's. A saved text body is read in and masked; where the
 *  policy replaces something the masked text stays in the row and the ref is
 *  removed. A body stored as bytes is not read, except the raw terminal copy,
 *  whose ref is removed when its text holds a match. */
export function storedBodyDeliveryMask(
  policy: DeliveryRedactionPolicy, readBody: (ref: BodyRef) => string | null,
  piiReplacements: ReturnType<typeof operatorPiiReplacements> = [], observe?: ObserveFileRedaction
): DeliveryMask {
  return (row) => {
    // Host attribution is outside the event payload. Preserve the writer's
    // existing opt-in scrub on it while leaving ids and chain fields intact.
    const withHost = 'hostname' in row && typeof row.hostname === 'string' ? row.hostname : null
    const host = withHost === null ? null : scrubOperatorPii(withHost, piiReplacements)
    const event = host === withHost ? row : { ...row, hostname: host }
    const original: Record<string, unknown> = row.data
    let data = original
    const loaded: string[] = []
    const hiddenRefs: string[] = []
    for (const [field, body] of Object.entries(TEXT_FIELDS)) {
      const refField = BODY_REF_FOR[field]
      const ref = original[refField] as BodyRef | undefined
      if (refField === RAW_TERMINAL_REF && ref?.encoding === 'base64') {
        // Read as the text it is: a session's raw chunk and its text chunk are
        // cut apart separately, so the text beside it is not always these bytes.
        const stored = readBody(ref)
        if (stored !== null) {
          const text = Buffer.from(stored, 'base64').toString('utf8')
          if (redactForDelivery({ agentType: row.agentType, data: { stdout: text } }, policy).replacements.length) hiddenRefs.push(refField)
        }
        continue
      }
      if (ref?.encoding !== 'text') continue
      const text = readBody(ref)
      if (text === null) continue
      const saved = body
        ? { data: text, encoding: 'text', size: ref.size, ...(ref.truncated ? { truncated: true } : {}),
            ...(ref.totalSize !== undefined ? { totalSize: ref.totalSize } : {}) }
        : text
      const inline = original[field]
      const inlineBody = inline as { data?: unknown } | undefined
      const hasInline = body ? typeof inlineBody?.data === 'string' && inlineBody.data.length > 0
        : typeof inline === 'string' && inline.length > 0
      if (hasInline) {
        // Older rows can hold both. The ref must not become a way to retrieve
        // the original bytes when the inline text and the saved copy differ.
        const alternate = redactForDelivery({ agentType: row.agentType, data: { [field]: saved } }, policy)
        if (alternate.replacements.length) {
          hiddenRefs.push(refField)
          if (Object.hasOwn(TERMINAL_TEXT, field)) hiddenRefs.push(RAW_TERMINAL_REF)
        }
        continue
      }
      if (data === original) data = { ...original }
      data[field] = saved
      loaded.push(field)
    }
    const masked = redactForDelivery({ agentType: row.agentType, data }, policy)
    if (observe && (masked.hits.length || host !== withHost)) observe(row, masked.hits, host !== withHost)
    if (masked.data === data && !hiddenRefs.length) return event

    // Only inline a saved text field when it was replaced. Its original
    // reference must not be able to recover the unmasked bytes.
    const result = { ...masked.data }
    delete result.redactions
    for (const field of hiddenRefs) delete result[field]
    for (const field of loaded) {
      if (masked.data[field] !== data[field]) continue
      if (Object.hasOwn(original, field)) result[field] = original[field]
      else delete result[field]
    }
    for (const replacement of masked.replacements) {
      const field = replacement.field.split('/')[1]
      if (Object.hasOwn(BODY_REF_FOR, field)) delete result[BODY_REF_FOR[field]]
      // Colour codes can split a value in the raw bytes that the cleaned text
      // holds whole, so a replacement in the text also takes the raw copy.
      if (Object.hasOwn(TERMINAL_TEXT, field)) delete result[RAW_TERMINAL_REF]
    }
    return { ...event, data: result }
  }
}
