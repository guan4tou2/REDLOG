// Reading a recorded shell command line into words, without running it. Pure:
// no Node module, so the renderer reads command lines with the same rules as
// core. Moved out of target-extractor.ts (#176) so tunnel intervals can be read
// in the renderer; target-extractor, scan-output-flags and credential-detector
// read through it.
//
// Two syntaxes, chosen by the row's recorded shell, never by the machine
// RedLog runs on: POSIX (bash, zsh) and PowerShell (`powershell`, which the
// PowerShell hook records on every OS, or `pwsh`).

export interface ShellToken {
  text: string
  start: number
  end: number
  kind: 'word' | 'redirect' | 'separator' | 'invalid'
}

const MAX_SEGMENTS = 32
const RESERVED = /^(?:if|then|elif|else|do|while|until|!|\{|\()$/
const ASSIGNMENT = /^[a-zA-Z_][a-zA-Z_0-9]*=/

// Shell wrappers have only the options whose effect on the command position is
// known here. Unknown options (including forms that supply a new command string)
// leave the segment ambiguous.
export interface PrefixOptions {
  switches?: string[]
  values?: string[]
}
const PREFIXES: Partial<Record<string, PrefixOptions>> = {
  sudo: {
    switches: ['-A', '-b', '-E', '-H', '-i', '-k', '-n', '-P', '-s', '-S', '--askpass', '--background', '--login', '--preserve-env', '--shell', '--set-home', '--non-interactive', '--stdin'],
    values: ['-C', '-D', '-g', '-h', '-p', '-R', '-r', '-T', '-t', '-U', '-u', '--close-from', '--chdir', '--group', '--host', '--prompt', '--chroot', '--role', '--command-timeout', '--type', '--other-user', '--user']
  },
  doas: { switches: ['-n'], values: ['-u'] },
  env: { switches: ['-', '-i', '-v', '--ignore-environment', '--debug'], values: ['-u', '-C', '--unset', '--chdir'] },
  time: { switches: ['-p', '-a', '-v', '-q', '--portability', '--append', '--verbose', '--quiet'], values: ['-f', '-o', '--format', '--output'] },
  nohup: {},
  exec: { switches: ['-c', '-l'], values: ['-a'] },
  command: { switches: ['-p'] },
  nice: { values: ['-n', '--adjustment'] },
  stdbuf: { values: ['-i', '-o', '-e', '--input', '--output', '--error'] },
  timeout: { switches: ['--foreground', '--preserve-status', '-v', '--verbose'], values: ['-k', '-s', '--kill-after', '--signal'] }
}

export function* shellTokens(line: string): Generator<ShellToken> {
  const redirect = /(?:\d*(?:<<<|<<-?|>>|<>|>\||[<>]&?|[<>])|&>>?)/y
  const separator = /(?:&&|\|[|&]|[;|&\n])/y
  const plain = /[^\s;|&<>'"\x60\\$()]+/y
  let i = 0
  let groups = 0
  while (i < line.length) {
    const char = line[i]
    if (char !== '\n' && /\s/.test(char)) {
      i++
      continue
    }
    if (char === '#') {
      const newline = line.indexOf('\n', i)
      i = newline === -1 ? line.length : newline
      continue
    }
    const start = i
    redirect.lastIndex = separator.lastIndex = i
    const redirection = redirect.exec(line)?.[0]
    const operator = redirection ?? separator.exec(line)?.[0]
    if (operator) {
      const kind = redirection ? 'redirect' : 'separator'
      i += operator.length
      yield { kind, text: operator, start, end: i }
      continue
    }
    if (char === '(' || (char === ')' && groups > 0)) {
      groups += char === '(' ? 1 : -1
      yield { kind: char === '(' ? 'word' : 'separator', text: char, start, end: ++i }
      continue
    }

    // Substitutions have their own quote context. Keep them opaque even when
    // they contain delimiters or nested substitutions.
    const contexts = [{ quote: '', parens: 0 }]
    while (i < line.length) {
      const current = contexts[contexts.length - 1]
      const c = line[i]
      if (c === '\\' && current.quote !== "'") {
        i = Math.min(i + 2, line.length)
        continue
      }
      if (current.quote === '\x60') {
        if (c === current.quote) contexts.pop()
      } else if (current.quote === "'") {
        if (c === current.quote) current.quote = ''
      } else if (c === '$' && line[i + 1] === '(') {
        contexts.push({ quote: '', parens: 1 })
        i += 2
        continue
      } else if (current.quote === '"') {
        if (c === '"') current.quote = ''
        else if (c === '\x60') contexts.push({ quote: c, parens: 0 })
      } else if (c === "'" || c === '"') {
        current.quote = c
      } else if (c === '\x60') {
        contexts.push({ quote: c, parens: 0 })
      } else if (current.parens > 0) {
        if (c === '(') current.parens++
        if (c === ')' && --current.parens === 0) contexts.pop()
      } else {
        if (/[\s;|&<>]/.test(c) || (c === ')' && groups > 0)) break
        plain.lastIndex = i
        if (plain.test(line)) {
          i = plain.lastIndex
          continue
        }
      }
      i++
    }
    const kind = contexts.length === 1 && contexts[0].quote === '' ? 'word' : 'invalid'
    yield { kind, text: line.slice(start, i), start, end: i }
  }
}

export function firstOperand(words: ShellToken[], i: number, options: PrefixOptions): number | null {
  while (words[i]?.text.startsWith('-')) {
    const option = words[i++].text
    if (option === '--') break
    if (options.switches?.includes(option)) continue
    const equals = option.indexOf('=')
    const name = equals === -1 ? option : option.slice(0, equals)
    if (options.values?.includes(name)) {
      if (equals === -1) i++
      continue
    }
    if (option.startsWith('--') || option.length < 2) return null
    // Short options can be grouped, and a value option can take an attached value.
    for (let j = 1; j < option.length; j++) {
      const flag = `-${option[j]}`
      if (options.switches?.includes(flag)) continue
      if (!options.values?.includes(flag)) return null
      if (j === option.length - 1) i++
      break
    }
  }
  return i
}

export function commandStart(words: ShellToken[], from = 0): number | null {
  let i = from
  while (i < words.length) {
    const word = words[i++].text
    if (RESERVED.test(word) || ASSIGNMENT.test(word)) continue
    const prefix = Object.hasOwn(PREFIXES, word) ? PREFIXES[word] : undefined
    if (!prefix) return i - 1
    const next = firstOperand(words, i, prefix)
    if (next === null) return null
    i = next
    if (word === 'timeout' && !/^\d+(?:\.\d+)?[smhd]?$/.test(words[i++]?.text ?? '')) return null
  }
  return null
}

/** One simple command of a shell line and the operator that ended it.
 *  `text` is the command from its program on, or null when it cannot be read
 *  (an option of a wrapper not known here, a pending redirect); `empty` says
 *  the segment held no word at all. `separator` is null for the last one. */
export interface ShellSegment { text: string | null; empty: boolean; separator: string | null }
/** Why `shellSegments` stopped: the line's end, a token it cannot read,
 *  `MAX_SEGMENTS`, or a here-document (whose body is not read). */
export type ShellSegmentsEnd = 'end' | 'invalid' | 'limit' | 'heredoc'

/** Each simple command of a shell line with the separator after it, as
 *  `simpleCommands` reads them. Stops at the first token it cannot read, and
 *  after `MAX_SEGMENTS`; the return value says which. */
export function* shellSegments(line: string): Generator<ShellSegment, ShellSegmentsEnd> {
  let words: ShellToken[] = []
  let redirectPending = false
  let segments = 0
  function command(): string | null {
    const start = commandStart(words)
    if (redirectPending || start === null) return null
    let text = words[start].text
    for (let i = start + 1; i < words.length; i++) {
      const gap = line.slice(words[i - 1].end, words[i].start)
      text += (/^\s*$/.test(gap) ? gap : ' ') + words[i].text
    }
    return text
  }
  for (const token of shellTokens(line)) {
    if (token.kind === 'invalid') return 'invalid'
    if (token.kind === 'separator') {
      yield { text: command(), empty: words.length === 0, separator: token.text }
      if (++segments === MAX_SEGMENTS) return 'limit'
      words = []
      redirectPending = false
    } else if (token.kind === 'redirect') {
      // A here-document body may contain arbitrary command-shaped text: the
      // command it feeds is read (`ssh user@host <<EOF`), nothing after it.
      if (/^\d*<<-?$/.test(token.text)) {
        yield { text: command(), empty: words.length === 0, separator: null }
        return 'heredoc'
      }
      redirectPending = true
    } else if (redirectPending) {
      redirectPending = false
    } else {
      words.push(token)
    }
  }
  yield { text: command(), empty: words.length === 0, separator: null }
  return 'end'
}

/** Each simple command of a shell line, from its program on, as
 *  `firstSimpleCommand` reads the first. Stops at the first token it cannot
 *  read, and after `MAX_SEGMENTS`. */
export function* simpleCommands(line: string): Generator<string> {
  for (const segment of shellSegments(line)) if (segment.text) yield segment.text
}

/** The first simple command of a shell line, from its program on: past
 *  assignments, reserved words and the wrappers `PREFIXES` knows. `null`
 *  when the line cannot be read. */
export function firstSimpleCommand(line: string): string | null {
  for (const command of simpleCommands(line)) return command
  return null
}

/** Literal words of a standalone command. Reject words that need expansion
 * or unescaping, and keep the quote state for a leading tilde. An unquoted
 * comma is literal in POSIX shells (`-mc 200,301`, `-p 22,80`); it only
 * splits inside brace expansion, and `{` stays outside the class. */
export function literalCommandWords(line: string): Array<{ value: string; quoted: boolean }> | null {
  const words: Array<{ value: string; quoted: boolean }> = []
  for (const token of shellTokens(line)) {
    if (token.kind !== 'word') return null
    const raw = token.text
    if (/^'[^']*'$/.test(raw) || /^"[^"$`\\]*"$/.test(raw)) {
      words.push({ value: raw.slice(1, -1), quoted: true })
    } else if (/^[\p{L}\p{M}\p{N}_./:+~=,-]+$/u.test(raw)) {
      words.push({ value: raw, quoted: false })
    } else return null
  }
  return words
}

// ---- PowerShell, and either syntax by the recorded shell -------------------
// Moved from scan-output-flags.ts (#176).

export const isPowerShell = (shell: unknown): boolean =>
  typeof shell === 'string' && /^(?:powershell|pwsh)(?:\.exe)?$/i.test(shell)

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
    // `@` opens a splat or an array only at the start of a word: `op@host` is literal.
    if (c === '@' && word === null) bad = true
    if ('$`(){}<>,&'.includes(c)) bad = true
    if (c === '~' && word === null) bad = true
    word = (word ?? '') + c
  }
  endCommand()
  return out
}

/** The literal words of each simple command, in the command's own syntax. */
export function commandWords(command: string, shell: unknown): Array<string[] | null> {
  const line = command.slice(0, 8192)
  if (isPowerShell(shell)) return powershellCommands(line)
  return [...simpleCommands(line)].map((simple) => {
    const literal = literalCommandWords(simple)
    if (!literal || literal.some((w) => !w.quoted && w.value.startsWith('~'))) return null
    return literal.map((w) => w.value)
  })
}

/** The program a word names, lower case and without `.exe`. Both separators
 *  are read, so a Windows program path names its program. */
export const programOf = (word: string): string =>
  word.replace(/[\\/]+$/, '').replace(/^.*[\\/]/, '').replace(/^[A-Za-z]:/, '').replace(/\.exe$/i, '').toLowerCase()

// Unquoted characters no POSIX shell expands. `[`, `*`, `?` and `{` are left
// out: whether they glob depends on the shell's options and the files present.
const UNQUOTED_PART = /^[\p{L}\p{M}\p{N}_./:+=@,%-]+/u

/** The literal words of one simple command, each word made of unquoted
 *  parts, '…' parts and "…" parts with nothing to expand (`LocalForward="8080
 *  host:80"` is one word). Null when any word needs the shell to read it; an
 *  unquoted `~` at the start of a word does. */
function literalWords(line: string): string[] | null {
  const out: string[] = []
  for (const token of shellTokens(line)) {
    if (token.kind !== 'word') return null
    const raw = token.text
    if (raw.startsWith('~')) return null
    let word = '', i = 0
    while (i < raw.length) {
      const c = raw[i]
      if (c === "'") {
        const j = raw.indexOf("'", i + 1)
        if (j < 0) return null
        word += raw.slice(i + 1, j); i = j + 1
      } else if (c === '"') {
        const j = raw.indexOf('"', i + 1)
        if (j < 0) return null
        const inner = raw.slice(i + 1, j)
        if (/[$`\\!]/.test(inner)) return null
        word += inner; i = j + 1
      } else {
        const m = UNQUOTED_PART.exec(raw.slice(i))
        if (!m) return null
        word += m[0]; i += m[0].length
      }
    }
    out.push(word)
  }
  return out
}

/** One readable simple command of a recorded line: its literal words, and
 *  whether a POSIX `&` sent it to the background. */
export interface RecordedCommand { words: string[]; background: boolean }

/** Every simple command of a recorded line, read strictly: null when any part
 *  of the line cannot be read as literal words in the row's own syntax (a
 *  variable, a substitution, an unquoted `~`, an unknown wrapper option, a
 *  here-document, a token the reader stops at, or more than `MAX_SEGMENTS`).
 *  A caller that claims something about a line claims it about all of it. */
export function recordedCommands(command: string, shell: unknown): RecordedCommand[] | null {
  if (typeof command !== 'string' || command.length > 8192) return null
  if (isPowerShell(shell)) {
    const commands = powershellCommands(command)
    // `--%` passes the rest of the line through unparsed.
    if (commands.some((words) => words === null || words.includes('--%'))) return null
    return (commands as string[][]).map((words) => ({ words, background: false }))
  }
  const out: RecordedCommand[] = []
  const segments = shellSegments(command)
  for (;;) {
    const next = segments.next()
    if (next.done) return next.value === 'end' ? out : null
    const { text, empty, separator } = next.value
    if (empty) {
      // `a ;; b`, a leading `&`: nothing to read, and nothing to put in the background.
      if (separator === '&') return null
      continue
    }
    if (text === null) return null
    const words = literalWords(text)
    if (!words) return null
    out.push({ words, background: separator === '&' })
  }
}
