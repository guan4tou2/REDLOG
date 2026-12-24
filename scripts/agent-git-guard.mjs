#!/usr/bin/env node
// PreToolUse hook of the worker, reviewer and architect subagents
// (.claude/agents/*.md). Refuses the git and gh commands their definitions
// forbid, so the rule does not rest on the prompt alone.
//
// It reads the command text. It is a guard against a slip, not a sandbox: a
// script that runs git, or `sh -c "…"`, is not seen. The main thread has no
// such hook; it is the one that commits.
//
// Exit 2 blocks the call and shows stderr to the agent. Input this cannot read
// is let through with exit 0: a broken guard must not stop every command.
import { readFileSync } from 'node:fs'

/** Splits a command line into simple commands, each a list of words. */
function commands(text) {
  const out = []
  let words = []
  let word = null
  let quote = null
  const endWord = () => { if (word !== null) words.push(word); word = null }
  const endCommand = () => { endWord(); if (words.length) out.push(words); words = [] }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === quote) quote = null
      else word += c
    } else if (c === '"' || c === "'") { quote = c; word ??= '' }
    else if (c === '\\' && text[i + 1] === '\n') i++
    else if (';|&\n()'.includes(c)) endCommand()
    else if (/\s/.test(c)) endWord()
    else word = (word ?? '') + c
  }
  endCommand()
  return out
}

const WRAPPERS = new Set(['rtk', 'command', 'env', 'sudo', 'time', 'exec', 'then', 'do', 'else', '!', '{'])
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace'])

/** What is forbidden in one simple command, or null. */
function forbidden(words) {
  let i = 0
  while (i < words.length && (WRAPPERS.has(words[i]) || /^\w+=/.test(words[i]))) i++
  const program = (words[i] ?? '').split(/[\\/]/).pop().replace(/\.exe$/i, '')
  let args = words.slice(i + 1)
  if (program === 'gh') {
    return args[0] === 'pr' && ['create', 'merge'].includes(args[1]) ? `gh pr ${args[1]}` : null
  }
  if (program !== 'git') return null
  while (args[0]?.startsWith('-')) args = args.slice(GIT_OPTIONS_WITH_VALUE.has(args[0]) ? 2 : 1)
  const [sub, ...rest] = args
  if (['commit', 'push', 'merge'].includes(sub)) return `git ${sub}`
  if (sub === 'stash' && !['list', 'show'].includes(rest[0])) return 'git stash'
  if (sub === 'add' && rest.some((a) => ['-A', '--all', '.'].includes(a))) return 'git add of everything'
  return null
}

let command
try {
  command = JSON.parse(readFileSync(0, 'utf8')).tool_input?.command
} catch {
  process.exit(0)
}
if (typeof command !== 'string') process.exit(0)

const hit = commands(command).map(forbidden).find(Boolean)
if (hit) {
  process.stderr.write(
    `Blocked: ${hit}. This subagent does not commit, push, merge, stash or stage everything; ` +
    'several sessions share this repository. Leave the changes in the working tree and report them. The caller commits.\n'
  )
  process.exit(2)
}
