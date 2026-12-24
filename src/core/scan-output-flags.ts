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
// Two things about a recorded command decide how it is read, and both come
// from the row, never from the machine RedLog runs on:
//   - the shell (`data.shell`) decides the syntax: PowerShell (`powershell`,
//     which the PowerShell hook records on every OS) or POSIX (bash, zsh);
//   - the recorded working directory decides the path flavour: a drive letter
//     or UNC path is Windows, a leading `/` is POSIX. pwsh on Linux is
//     PowerShell syntax with POSIX paths.
// A command whose paths are in one flavour never matches a file recorded in the
// other: a WSL or Git Bash path (`/home/…`, `/c/…`) is not compared with
// `C:\…`. Windows paths compare without regard to case.
//
// Only literal words are read. A word that needs the shell to expand it
// (`$OUT`, `$(date)`, a backtick, an unquoted `~`) makes the command
// unreadable here and nothing is claimed for it, and so does a directory change
// anywhere in the line.

import path from 'path'
import { literalCommandWords, simpleCommands } from './target-extractor'
import { queryEventById } from './db/event-queries'
import { kindTagOf } from './kinds/tag'

export type PathFlavour = 'win32' | 'posix'

export interface NamedOutput {
  /** Absolute path in the command's own flavour, resolved against its cwd. */
  path: string
  flavour: PathFlavour
  /** The option that names it, as typed: `-oX`, `-oA`, `-o`, `-je`, … */
  flag: string
}

const WIN_ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/
/** The flavour of a recorded working directory, or null when it is neither an
 *  absolute Windows path nor an absolute POSIX path. */
export function cwdFlavour(cwd: unknown): PathFlavour | null {
  if (typeof cwd !== 'string') return null
  if (WIN_ABSOLUTE.test(cwd)) return 'win32'
  if (cwd.startsWith('/')) return 'posix'
  return null
}

const isPowerShell = (shell: unknown): boolean =>
  typeof shell === 'string' && /^(?:powershell|pwsh)(?:\.exe)?$/i.test(shell)

const DIRECTORY_CHANGE = /^(?:cd|chdir|pushd|popd|sl|set-location|push-location|pop-location)$/

/** PowerShell words of each simple command: literal words only. A command
 *  holding anything PowerShell would expand or evaluate is null. */
function powershellCommands(line: string): Array<string[] | null> {
  const out: Array<string[] | null> = []
  let words: string[] = []
  let word: string | null = null
  let bad = false
  const endWord = (): void => { if (word !== null) words.push(word); word = null }
  const endCommand = (): void => {
    endWord()
    if (words.length || bad) out.push(bad ? null : words)
    words = []; bad = false
  }
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === "'") {
      // Literal; '' inside is one quote.
      let j = i + 1, text = ''
      for (; j < line.length; j++) {
        if (line[j] === "'") { if (line[j + 1] === "'") { text += "'"; j++; continue } break }
        text += line[j]
      }
      if (j >= line.length) { bad = true; break }
      word = (word ?? '') + text; i = j; continue
    }
    if (c === '"') {
      const j = line.indexOf('"', i + 1)
      if (j < 0) { bad = true; break }
      const text = line.slice(i + 1, j)
      if (/[$`]/.test(text)) bad = true
      word = (word ?? '') + text; i = j; continue
    }
    if (c === ' ' || c === '\t') { endWord(); continue }
    if (c === ';' || c === '\n' || c === '|' || (c === '&' && line[i + 1] === '&')) {
      if (c !== ';' && c !== '\n' && line[i + 1] === c) i++
      endCommand(); continue
    }
    if (c === '#' && word === null) break
    // The call operator: `& 'C:\Program Files\Nmap\nmap.exe' -oX …`.
    if (c === '&' && word === null && words.length === 0 && /\s/.test(line[i + 1] ?? '')) continue
    if ('$`(){}@<>,&'.includes(c)) bad = true
    if (c === '~' && word === null) bad = true
    word = (word ?? '') + c
  }
  endCommand()
  return out
}

/** The literal words of each simple command, in the command's own syntax. */
function commandWords(command: string, shell: unknown): Array<string[] | null> {
  const line = command.slice(0, 8192)
  if (isPowerShell(shell)) return powershellCommands(line)
  return [...simpleCommands(line)].map((simple) => {
    const literal = literalCommandWords(simple)
    if (!literal || literal.some((w) => !w.quoted && w.value.startsWith('~'))) return null
    return literal.map((w) => w.value)
  })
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

/** Both separators are read, so a Windows program path names its program. */
const programOf = (word: string): string => path.win32.basename(word).replace(/\.exe$/i, '').toLowerCase()

function namedIn(words: string[]): Array<{ file: string; flag: string }> {
  const program = programOf(words[0] ?? '')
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

/** `file` against `cwd` in one flavour, or null when it cannot be placed
 *  without knowing more (a Windows drive-relative path such as `D:x.xml`). */
function resolveIn(flavour: PathFlavour, cwd: string, file: string): string | null {
  if (flavour === 'posix') return path.posix.resolve(cwd, file)
  if (/^[A-Za-z]:(?![\\/])/.test(file)) return null
  return path.win32.resolve(cwd, file)
}

/** The Nmap XML, ffuf JSON and nuclei JSON(L) files a command line names.
 *  `shell` is the row's `data.shell`; `cwd` its recorded working directory. */
export function namedScanOutputs(command: string, cwd: string, shell?: unknown): NamedOutput[] {
  const flavour = cwdFlavour(cwd)
  if (typeof command !== 'string' || !flavour) return []
  const commands = commandWords(command, shell)
  // A directory change inside the line moves what a relative path means.
  if (commands.some((words) => words && DIRECTORY_CHANGE.test(programOf(words[0] ?? '')))) return []
  const out: NamedOutput[] = []
  for (const words of commands) {
    if (!words) continue
    for (const { file, flag } of namedIn(words)) {
      const resolved = resolveIn(flavour, cwd, file)
      if (resolved) out.push({ path: resolved, flavour, flag })
    }
  }
  return out
}

/** Whether a named output is the attached file's recorded path. */
export function sameFile(named: NamedOutput, recorded: string): boolean {
  if (named.flavour === 'posix') return recorded.startsWith('/') && path.posix.normalize(recorded) === named.path
  return WIN_ABSOLUTE.test(recorded) && path.win32.normalize(recorded).toLowerCase() === named.path.toLowerCase()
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
  const out: CommandNamingFile[] = []
  for (const entry of related.slice(0, 50)) {
    const id = (entry as { event_id?: unknown } | null)?.event_id
    if (typeof id !== 'string') continue
    const command = queryEventById(id)
    if (!command || kindTagOf(command.agentType, command.data) !== 'shell:command_end') continue
    const named = namedScanOutputs(command.data.command as string, command.data.cwd as string, command.data.shell)
      .find((n) => sameFile(n, original))
    if (named) out.push({ eventId: id, flag: named.flag, command: (command.data.command as string).slice(0, 300) })
  }
  return out
}
