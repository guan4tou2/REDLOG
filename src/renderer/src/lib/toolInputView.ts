// How the transcript reads an agent tool call's input (#15).
//
// The input is shown as recorded, only laid out: one line saying what the call
// does (`$ <command>` for a shell tool, `<Tool> <path>` for a file tool), and
// every other field below it as its own labelled value. A string value keeps
// its newlines, so an Edit's old and new text read as text rather than as one
// escaped JSON line. Nothing is dropped, renamed or inferred.

export interface ToolInputField {
  key: string
  value: string
}

export interface ToolInputView {
  /** what the call does, in one line where the input allows */
  summary: string
  /** the fields the summary did not use, in recorded order */
  fields: ToolInputField[]
}

// Tools that run a command line. Matched case-insensitively, because Claude
// Code says `Bash` where Codex and opencode say `shell`, `bash` or `exec_command`.
const SHELL_TOOLS = new Set(['bash', 'shell', 'exec_command', 'local_shell', 'run_shell_command', 'powershell'])
const COMMAND_KEYS = ['command', 'cmd']
// The field that names what a tool acts on, by preference.
const SUBJECT_KEYS = ['command', 'cmd', 'file_path', 'notebook_path', 'filePath', 'path', 'url', 'query', 'pattern', 'description']

function asText(value: unknown): string {
  if (typeof value === 'string') return value
  try { return JSON.stringify(value, null, 2) ?? String(value) } catch { return String(value) }
}

/** A command recorded as an argv list, `['bash', '-lc', 'id']`, reads as the
 *  line the shell was given. Any other list is joined as words. */
function commandLine(value: unknown): string | null {
  if (typeof value === 'string') return value || null
  if (!Array.isArray(value) || value.length === 0 || !value.every((part) => typeof part === 'string')) return null
  const argv = value as string[]
  if (argv.length === 3 && /^(?:.*\/)?(?:ba|z|da|k)?sh$/.test(argv[0]) && /^-l?c$/.test(argv[1])) return argv[2]
  return argv.join(' ')
}

export function toolInputView(tool: string, input: unknown): ToolInputView {
  if (input == null) return { summary: tool, fields: [] }
  if (typeof input !== 'object' || Array.isArray(input)) {
    const text = asText(input)
    return { summary: text || tool, fields: [] }
  }
  const record = input as Record<string, unknown>
  const entries = Object.entries(record).filter(([, value]) => value !== undefined)
  let used: string | null = null
  let summary = tool
  if (SHELL_TOOLS.has(tool.toLowerCase())) {
    for (const key of COMMAND_KEYS) {
      const line = commandLine(record[key])
      if (line !== null) { used = key; summary = `$ ${line}`; break }
    }
  }
  if (used === null) {
    for (const key of SUBJECT_KEYS) {
      const value = key === 'command' || key === 'cmd' ? commandLine(record[key]) : record[key]
      if (typeof value === 'string' && value) { used = key; summary = `${tool} ${value}`; break }
    }
  }
  return {
    summary,
    fields: entries.filter(([key]) => key !== used).map(([key, value]) => ({ key, value: asText(value) }))
  }
}

/** The input as one block of text, for a copied step. */
export function toolInputText(view: ToolInputView): string {
  return [view.summary, ...view.fields.map((field) => `${field.key}: ${field.value}`)].join('\n')
}
