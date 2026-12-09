import path from 'node:path'
import { firstSimpleCommand, literalCommandWords } from '../target-extractor'
import { programName } from '../terminal-class'

const PYTHON = /^python(?:[23](?:\.\d+)?)?$/
const MODULE = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/

export function canGroupByPurpose(program: string): boolean {
  return program === 'cat' || program === 'vim' || PYTHON.test(program)
}

export function isCommandPurpose(pattern: string): boolean {
  const delim = pattern.indexOf(' ')
  if (delim < 1 || pattern.length > 512 || /[@\u0000-\u001f]/.test(pattern)) return false
  const program = pattern.slice(0, delim)
  const operand = pattern.slice(delim + 1)
  if (!canGroupByPurpose(program)) return false
  if (PYTHON.test(program)) {
    if (operand.startsWith('-m ')) return MODULE.test(operand.slice(3))
    if (!operand.endsWith('.py')) return false
  }
  return /^(?:\/|[A-Za-z]:\/|~\/).+/.test(operand)
}

function filePurpose({ value: operand, quoted }: { value: string; quoted: boolean }, cwd: unknown): string | null {
  // Link traversal and shell expansion cannot be reconstructed from a row.
  if (!/^(?:~\/)?[\p{L}\p{M}\p{N} _./:+-]+$/u.test(operand)
    || operand.startsWith('-') || operand.startsWith('+') || operand.split('/').includes('..')) return null
  if (!quoted && operand.startsWith('~/')) return '~/' + path.posix.normalize(operand.slice(2))
  if (/^[A-Za-z]:\//.test(operand)) return path.win32.normalize(operand).replaceAll('\\', '/')
  if (path.posix.isAbsolute(operand)) return path.posix.normalize(operand)
  if (typeof cwd !== 'string' || /[@\u0000-\u001f]/.test(cwd) || cwd.split(/[/\\]/).includes('..')) return null
  if (/^[A-Za-z]:[/\\]/.test(cwd)) return path.win32.join(cwd, operand).replaceAll('\\', '/')
  return path.posix.isAbsolute(cwd) ? path.posix.join(cwd, operand) : null
}

/** A purpose is a module or a literal file, with no shell interpolation.
 * A compound command or unsupported syntax keeps the old question group. */
export function commandUse(command: string, cwd: unknown): { program: string; purpose?: string } | null {
  const segment = firstSimpleCommand(command)
  if (segment === null) return null
  const words = segment.split(/\s+/).filter(Boolean)
  const program = programName(words)
  if (!program || /['"`$\\]/.test(program)) return null
  const generic = { program }
  if (!canGroupByPurpose(program) || segment !== command.trim() || words[0].split('/').at(-1) !== program) return generic
  const args = literalCommandWords(segment)?.slice(1)
  if (!args) return generic

  const [first, second] = args
  let purpose: string | null = null
  if (PYTHON.test(program)) {
    if (first?.value === '-m' && second && MODULE.test(second.value)) purpose = `-m ${second.value}`
    else if (first?.value.endsWith('.py')) purpose = filePurpose(first, cwd)
  } else {
    const operands = first?.value === '--' ? args.slice(1) : args
    if (operands.length === 1) purpose = filePurpose(operands[0], cwd)
  }
  const label = purpose === null ? '' : `${program} ${purpose}`
  return isCommandPurpose(label) ? { program, purpose: label } : generic
}
