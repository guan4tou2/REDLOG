// Which output files a recorded scan command names (#176).
//
// This never stands alone as a link between a command and a file. A shell
// command does not report what it wrote, and RedLog does not watch for it. The
// link starts with a file the operator attached and the commands
// `artifactRelatedCommands` already lists for it (same folder, running when
// the file was last written). For those commands only, this answers one
// further question from the recorded text: does the command line name this
// exact path as its Nmap, ffuf or nuclei output? That is a fact about what was
// typed, not proof that the tool wrote the file.
//
// Only literal words are read. A word that needs the shell to expand it
// (`$OUT`, `$(date)`, globs, an unquoted `~`) makes the command unreadable here
// and nothing is claimed for it, and so does a `cd` anywhere in the line.

import path from 'path'
import { literalCommandWords, simpleCommands } from './target-extractor'
import { queryEventById } from './db/event-queries'
import { kindTagOf } from './kinds/tag'

export interface NamedOutput {
  /** Absolute path, resolved against the command's working directory. */
  path: string
  /** The option that names it, as typed: `-oX`, `-oA`, `-o`, `-je`, … */
  flag: string
}

/** An option value: `-o x`, or Go's `-o=x` and `--o=x`. */
function optionValue(words: string[], i: number, names: readonly string[]): string | null {
  const w = words[i]
  for (const name of names) {
    for (const prefix of ['-', '--']) {
      const flag = prefix + name
      if (w === flag) return words[i + 1] ?? null
      if (w.startsWith(flag + '=')) return w.slice(flag.length + 1)
    }
  }
  return null
}

const hasOption = (words: string[], names: readonly string[]): boolean =>
  words.some((w) => names.some((n) => w === '-' + n || w === '--' + n || w.startsWith('-' + n + '=') || w.startsWith('--' + n + '=')))

function namedIn(words: string[]): Array<{ file: string; flag: string }> {
  const program = path.basename(words[0] ?? '').replace(/\.exe$/i, '')
  const out: Array<{ file: string; flag: string }> = []
  if (program === 'nmap') {
    for (let i = 1; i < words.length; i++) {
      // Nmap takes the value as the next word, or attached: `-oXscan.xml`.
      const m = /^-o([XA])(.*)$/.exec(words[i])
      if (!m) continue
      const value = m[2] || words[i + 1]
      if (!value || value === '-') continue
      out.push({ file: m[1] === 'A' ? value + '.xml' : value, flag: '-o' + m[1] })
    }
  } else if (program === 'ffuf') {
    // ffuf writes JSON to `-o` unless `-of` names another format; `all` adds
    // the extension to each file it writes.
    let format = 'json'
    for (let i = 1; i < words.length; i++) format = optionValue(words, i, ['of']) ?? format
    for (let i = 1; i < words.length; i++) {
      const value = optionValue(words, i, ['o'])
      if (!value) continue
      if (format === 'json') out.push({ file: value, flag: '-o' })
      else if (format === 'all') out.push({ file: value + '.json', flag: '-o' })
    }
  } else if (program === 'nuclei') {
    const jsonl = hasOption(words, ['jsonl', 'j', 'json'])
    for (let i = 1; i < words.length; i++) {
      const plain = optionValue(words, i, ['o', 'output'])
      if (plain && jsonl) out.push({ file: plain, flag: '-o' })
      for (const name of ['je', 'json-export', 'jle', 'jsonl-export']) {
        const value = optionValue(words, i, [name])
        if (value) out.push({ file: value, flag: '-' + name })
      }
    }
  }
  return out
}

/** The Nmap XML, ffuf JSON and nuclei JSON(L) files a command line names. */
export function namedScanOutputs(command: string, cwd: string): NamedOutput[] {
  if (typeof command !== 'string' || typeof cwd !== 'string' || !path.isAbsolute(cwd)) return []
  const out: NamedOutput[] = []
  const simples = [...simpleCommands(command.slice(0, 8192))]
  // A directory change inside the line moves what a relative path means.
  if (simples.some((s) => /^(?:cd|pushd|popd)(?:\s|$)/.test(s))) return []
  for (const simple of simples) {
    const literal = literalCommandWords(simple)
    if (!literal || literal.some((w) => !w.quoted && w.value.startsWith('~'))) continue
    for (const { file, flag } of namedIn(literal.map((w) => w.value))) {
      out.push({ path: path.resolve(cwd, file), flag })
    }
  }
  return out
}

export interface CommandNamingFile {
  /** The `command_end` row already listed in the artifact's `related_commands`. */
  eventId: string
  flag: string
  /** The recorded command line, first 300 characters. */
  command: string
}

/** Of the commands an attached file's row already lists as possibly related,
 *  those whose recorded command line names the file's original path. */
export function commandsNamingArtifact(artifactEventId: string): CommandNamingFile[] {
  const artifact = queryEventById(artifactEventId)
  if (!artifact || kindTagOf(artifact.agentType, artifact.data) !== 'file_transfer:artifact_added') return []
  const original = artifact.data.path
  const related = artifact.data.related_commands
  if (typeof original !== 'string' || !Array.isArray(related)) return []
  const file = path.resolve(original)
  const out: CommandNamingFile[] = []
  for (const entry of related.slice(0, 50)) {
    const id = (entry as { event_id?: unknown } | null)?.event_id
    if (typeof id !== 'string') continue
    const command = queryEventById(id)
    if (!command || kindTagOf(command.agentType, command.data) !== 'shell:command_end') continue
    const named = namedScanOutputs(command.data.command as string, command.data.cwd as string).find((n) => n.path === file)
    if (named) out.push({ eventId: id, flag: named.flag, command: (command.data.command as string).slice(0, 300) })
  }
  return out
}
