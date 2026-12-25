// Spec 080 step 2: the native confirmation for AI transcripts in an export.
//
// The main process asks, not the renderer. The renderer only asks main to ask,
// so nothing the page runs can approve: the row is written only after the
// operator presses the include button in this dialog. The text is main's own,
// in the two app languages; the renderer chooses the language and nothing
// else. Every line names a session and its counts, computed here from the
// same bytes the export will carry. Cancel is the default button.

import type { RawTranscriptFile } from '../core/evidence-rules'
import { compareCodeUnits } from '../core/code-unit-order'

export type ConfirmLocale = 'en' | 'zh-TW'

interface ConfirmText {
  title: string
  message: string
  line: string
  replaced: string
  cancel: string
  include: string
  unnamed: string
}

const EN: ConfirmText = {
  title: 'Include AI transcripts in this export?',
  message: '{{count}} AI transcript session(s) leave in this bundle, masked as previewed. The approval is recorded on the chain and in the bundle.',
  line: '{{agent}} {{session}}: {{lines}} line(s), {{changed}} changed by masking, {{bytes}} bytes',
  replaced: 'masking replaced {{list}}',
  cancel: 'Cancel',
  include: 'Include {{count}}',
  unnamed: 'unnamed'
}

const ZH_TW: ConfirmText = {
  title: '要把 AI 對話記錄放進這次匯出嗎？',
  message: '{{count}} 個 AI 對話 session 會依預覽遮蔽後隨這個證據包送出。核准會記在雜湊鏈上，也記在證據包裡。',
  line: '{{agent}} {{session}}：{{lines}} 行，遮蔽改了 {{changed}} 行，{{bytes}} 位元組',
  replaced: '遮蔽替代了 {{list}}',
  cancel: '取消',
  include: '放入 {{count}} 個',
  unnamed: '未具名'
}

export function confirmLocale(raw: unknown): ConfirmLocale {
  return raw === 'zh-TW' ? 'zh-TW' : 'en'
}

const fill = (s: string, vars: Record<string, string | number>): string =>
  s.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(vars[k] ?? ''))

/** A session id, agent kind or rule name as the dialog may print it. They
 *  come from snapshot rows, which accept any short string; one with a
 *  newline could write a line of its own into the dialog. So only a strict
 *  charset is printed (a UUID fits), else the placeholder. */
const NAME = /^[A-Za-z0-9._:-]{1,64}$/
const shown = (v: unknown, placeholder: string): string => (typeof v === 'string' && NAME.test(v) ? v : placeholder)

export interface ConfirmFile {
  file: RawTranscriptFile
  lines: number
  changedLines: number
}

/** The options for `dialog.showMessageBox`. Button 0 is Cancel and is the
 *  default, so Enter or Escape on a dialog the operator did not read approves
 *  nothing. */
export function rawTranscriptConfirmDialog(files: readonly ConfirmFile[], locale: ConfirmLocale): {
  type: 'question'; title: string; message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number; noLink: boolean
} {
  const text = locale === 'zh-TW' ? ZH_TW : EN
  const detail = files.map(({ file, lines, changedLines }) => {
    const rules = Object.entries(file.replacements).sort(([a], [b]) => compareCodeUnits(a, b)).map(([rule, n]) => `${shown(rule, '?')} ${n}`)
    const line = fill(text.line, {
      agent: shown(file.agentKind, text.unnamed), session: shown(file.sessionId, text.unnamed),
      lines, changed: changedLines, bytes: String(file.bytes)
    })
    return rules.length > 0 ? `${line}\n  ${fill(text.replaced, { list: rules.join(', ') })}` : line
  }).join('\n')
  return {
    type: 'question',
    title: text.title,
    message: fill(text.message, { count: files.length }),
    detail,
    buttons: [text.cancel, fill(text.include, { count: files.length })],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  }
}
