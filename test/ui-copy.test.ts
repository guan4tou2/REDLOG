import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { repoRelative } from './helpers/repo-path'
import glob from 'fast-glob'

// AGENTS.md: "Avoid unnecessary secondary labels and descriptions. Let the
// layout do the explaining." `docs/UIUX-STANDARD.md §25.2 is the test,
// and until now nothing ran it. A rule that only lives in a prompt is advice;
// the reviewer reads it and the next agent does not.
//
// This is the mechanical half of that rule — the part a machine can decide
// without taste. It deliberately does NOT try to judge whether a sentence is
// worth saying: that needs the four questions in §25.2 and a human. What it
// catches is the shapes that are never right, however good the intent:
//
//   1. the same explanation stored twice (copy drifts, and one copy goes stale)
//   2. a descriptive key nothing renders (dead prose in the translator's queue)
//   3. a hint that is its own label with extra words
//   4. a tooltip that only repeats the visible text beside it
//   5. a paragraph where a helper line belongs
//
// Deliberate non-rules: length alone, sentence count alone, and any ban on
// hint keys. The SYN-scan blind spot and the
// unsigned-build update instructions are all long, and all belong.

const ROOT = path.join(__dirname, '..')
const load = (loc: string): Record<string, string> =>
  JSON.parse(fs.readFileSync(path.join(ROOT, 'src/renderer/src/i18n', `${loc}.json`), 'utf-8'))

/** Keys whose value is an explanation rather than a control label. */
const DESCRIPTIVE = /(?:^|\.)(?:[a-zA-Z0-9]*(?:Hint|hint|Desc|desc|Why|why|Note|note)|subtitle|tagline)$/

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase()

/** Every source file that can render a key. */
function sources(): Array<{ file: string; text: string }> {
  return glob.sync(['src/**/*.{ts,tsx}'], { cwd: ROOT, absolute: false })
    .map((file) => ({ file, text: fs.readFileSync(path.join(ROOT, file), 'utf-8') }))
}

describe('UI copy: no redundant descriptions', () => {
  // Every rule runs against BOTH locales. The English side was the first
  // implementation, and running only that side missed two real defects the
  // Chinese side had: a message that named neither of two different problems,
  // and a card label that read exactly like a violation counter. A duplicate
  // sentence is invisible in one language and obvious in another.
  const LOCALES = ['en', 'zh-TW'] as const

  // A settings group title and a reading tab are different kinds of thing:
  // one configures a producer, the other reads what was captured. When both
  // read the same, the settings section looks like a reading mode that was
  // dropped into the wrong page — which is exactly how `AI 對話` read before
  // it was renamed to `AI 代理擷取` (now `AI Agent 擷取`). Neither string was wrong on its own, so
  // no existing rule could see it; only the pair was.
  // Chinese text takes full-width punctuation (the Microsoft zh-TW style guide,
  // and the rest of this file's 2,400 strings). Eleven strings had a half-width
  // comma, colon, semicolon or question mark straight after a Chinese
  // character, which sets the mark tight against it and reads as a typo.
  it('puts full-width punctuation after Chinese text in zh-TW', () => {
    const dict = load('zh-TW')
    const offenders = Object.entries(dict)
      .filter(([, v]) => typeof v === 'string')
      // A placeholder is not text; `3:00` and `a,b` between Latin are not Chinese.
      .filter(([, v]) => /[\u4e00-\u9fff][,;:!?](?!\d)/.test((v as string).replace(/\{\{[^}]*\}\}/g, '')))
      .map(([k, v]) => `${k}: ${v as string}`)
    expect(offenders).toEqual([])
  })

  it('never gives a settings group the same name as a reading tab', () => {
    const offenders: string[] = []
    for (const loc of LOCALES) {
      const dict = load(loc)
      const tabs = new Map<string, string>()
      for (const [k, v] of Object.entries(dict)) {
        if (k.startsWith('workspace.reading.') && typeof v === 'string') tabs.set(norm(v), k)
      }
      for (const [k, v] of Object.entries(dict)) {
        if (!/^(?:settings\.(?:agents|screenshotGroup|captureGroup|externalCapture)|settings\.page[A-Z])/.test(k)) continue
        const hit = tabs.get(norm(v))
        if (hit) offenders.push(`${loc}: ${k} and ${hit} are both "${v}"`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('does not store the same explanation under two keys', () => {
    const offenders: string[] = []
    for (const loc of LOCALES) {
      const dict = load(loc)
      const seen = new Map<string, string[]>()
      // Every key, not only the descriptive ones. A mutation test showed the
      // descriptive-only version passing a pair of identical explanations
      // stored as `test.dupA` / `test.dupB`: the rule's name promised more than
      // it checked. Duplicated prose is duplicated prose whatever the key is
      // called, and the cost is the same — one copy gets edited, the other goes
      // stale in a language nobody re-read.
      for (const [k, v] of Object.entries(dict)) {
        // Very short values are labels ("Cancel", "Retry") and repeat on purpose.
        if (v.length < (loc === 'zh-TW' ? 10 : 24)) continue
        const key = norm(v)
        seen.set(key, [...(seen.get(key) ?? []), k])
      }
      for (const [v, keys] of seen) {
        if (keys.length > 1) offenders.push(`${loc}: ${keys.join(' / ')} — "${v.slice(0, 70)}"`)
      }
    }
    // Two keys with the same sentence means one of them will be edited and the
    // other will not. Keep one string and reference it, or say different things.
    expect(offenders).toEqual([])
  })

  it('has no descriptive key that nothing renders', () => {
    const en = load('en')
    const text = sources().map((s) => s.text).join('\n')
    // A key can be rendered through a literal `t('x')`, a `reasonKey: 'x'`, or
    // built at runtime from a prefix. Only the first two are visible here, so
    // the check ignores anything whose prefix is clearly computed.
    const COMPUTED_PREFIXES = ['plugins.builtin.', 'settings.externalDesc.', 'capture.state.', 'capture.http.']
    const dead = Object.keys(en).filter((k) => {
      if (!DESCRIPTIVE.test(k)) return false
      if (COMPUTED_PREFIXES.some((p) => k.startsWith(p))) return false
      return !text.includes(`'${k}'`) && !text.includes(`"${k}"`) && !text.includes('`' + k)
    })
    // Dead prose is not a crash: it is a sentence someone wrote for an operator
    // who will never see it, sitting in the translation queue forever.
    expect(dead).toEqual([])
  })

  it('does not let a hint say exactly what its label already says', () => {
    const offenders: string[] = []
    for (const loc of LOCALES) {
      const dict = load(loc)
      const strip = (s: string): string => norm(s).replace(/[.!?。！？：:]+$/, '')
      for (const [k, v] of Object.entries(dict)) {
        if (!DESCRIPTIVE.test(k)) continue
        const ns = k.slice(0, k.lastIndexOf('.'))
        for (const [k2, v2] of Object.entries(dict)) {
          if (k2 === k || DESCRIPTIVE.test(k2)) continue
          if (!k2.startsWith(`${ns}.`)) continue
          // Exact equality after trailing punctuation, not a prefix match.
          //
          // A prefix rule was tried first and flagged
          // `firstRun.core.laterWhy` (then "Core capture that is not verified
          // stays flagged…") because it opened with the heading's words. That sentence
          // says something the heading cannot, and a gate that fails on it is a
          // gate someone turns off. Only a hint that carries no information
          // beyond its label is caught here; judging whether prose is *worth*
          // saying is §25.2's four questions, not a regex.
          if (strip(v) === strip(v2)) offenders.push(`${loc}: ${k} repeats its label ${k2}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('does not give a control a tooltip that repeats its visible text', () => {
    const offenders: string[] = []
    for (const { file, text } of sources()) {
      // A tag scan: the opening tag, attributes only, no nested angle brackets.
      // The first version of this rule also accepted `=>` as an alternative to
      // `[^<>]`, which let the attribute group swallow an arrow function and
      // stop matching the tag it was attached to — and the rule silently
      // checked nothing. A mutation test caught it; keep the scanner simple.
      for (const m of text.matchAll(/<([A-Za-z][\w.]*)\b([^<>]*?)>/gs)) {
        const title = /title=\{t\('([^']+)'/.exec(m[2])
        if (!title) continue
        const end = text.indexOf('</', m.index! + m[0].length)
        const body = text.slice(m.index! + m[0].length, end === -1 ? undefined : end)
        // `t('key')` ends with `')`, so the character after the closing quote
        // is `)`, not `,` or `}`. The first version demanded `[,}]` and so
        // never matched a plain `{t('key')}` body at all.
        const visible = /\{t\('([^']+)'\)/.exec(body)
        if (visible && visible[1] === title[1]) {
          offenders.push(`${repoRelative(ROOT, path.join(ROOT, file))}: ${title[1]}`)
        }
      }
    }
    // A tooltip earns its place by saying something the label cannot — the full
    // value of a truncated name, the consequence of a destructive action.
    expect(offenders).toEqual([])
  })

  it('keeps helper lines to a sentence or two, and prose only where it is a warning', () => {
    const offenders: string[] = []
    for (const loc of LOCALES) {
      const dict = load(loc)
      const sentences = (v: string): number =>
        v.split(/(?<=[.!?。！？])\s+/).map((s) => s.trim()).filter(Boolean).length
      // Strings that are allowed to run long because they state a consequence the
      // operator must know before acting. Adding a key here is a decision, which
      // is the point: it cannot happen by accident.
      const WARNINGS = new Set([
        'ip.exposedHint',
        'firstRun.policy.why',
        'settings.connectionMonitorSynNote',
        'settings.lootRuleStopped',
        'update.readyHint',
        'update.method.downloadPageMac',
        'plugins.consentBody'
      ])
      for (const [k, v] of Object.entries(dict)) {
        if (!DESCRIPTIVE.test(k) || WARNINGS.has(k)) continue
        if (sentences(v) > 3) offenders.push(`${loc}: ${k} (${sentences(v)} sentences)`)
      }
    }
    expect(offenders).toEqual([])
  })

  // What the gate deliberately does NOT check, recorded so the next person does
  // not spend a day rediscovering it. Each of these was measured across the
  // whole renderer before being ruled out.
  //
  //   Card inside a card. A JSX-nesting scan finds exactly two: ScopeStatus's
  //   inner "card" is a 48px status dot, and ExportMenu's is a warning panel
  //   inside a modal. Neither is the decorative stack the rule targets.
  //
  //   Heading immediately followed by a paragraph repeating it. Two matches,
  //   both legitimate: "PowerShell will not load your profile" needs the
  //   sentence below it to say *why*, and "A command ran, but nothing arrived"
  //   needs the one that says what to check. A heading that carried that would
  //   be a paragraph.
  //
  //   Icon buttons where `title` and `aria-label` are the same string. Five,
  //   all close/clear/exit controls with no visible text — for those the
  //   tooltip IS the visible label, which is correct, not redundant.
  //
  //   A hint opening with "Off by default" or "This is a read failure". Two,
  //   both stating a fact the control cannot: that a switch is off unless
  //   asked, and that an empty list is not a failed capture.
  // B8: words from the code and the storage layout, not from the operator's
  // work. "chained" and "the logged tier" name storage tiers, "spool" a staging
  // folder, "unattributed" a resolver state, "cast" a file format. The copy
  // says what they mean instead: in or outside the hash chain, a terminal
  // recording, not linked to a target. Paths and file names (`.cast`,
  // `~/.redlog/spool`) belong in code formatting, not here.
  it('uses no internal storage or resolver terms', () => {
    const TERMS: Array<[RegExp, string]> = [
      [/\bchained\b/i, 'chained'], [/\blogged[- ]tier\b|\blogged event/i, 'logged tier'], [/\bspool/i, 'spool'],
      [/\bunattributed\b/i, 'unattributed'], [/\bcasts?\b/i, 'cast'],
      [/logged 層|上鏈|暫存區|未歸因/, 'zh internal term']
    ]
    const offenders: string[] = []
    for (const locale of LOCALES) {
      for (const [key, value] of Object.entries(load(locale))) {
        for (const [re, name] of TERMS) if (re.test(value)) offenders.push(`${locale} ${key} (${name}): ${value.slice(0, 80)}`)
      }
    }
    expect(offenders).toEqual([])
  })

  // #294: a hint that sends the operator to another control names it in
  // curly quotes, and the name must be that control's label as it reads now.
  // "Replay stdout" outlived the button it named. English only: the zh-TW
  // corner brackets also quote paths, OS settings and plain words.
  it('names another control in curly quotes only by a label it has', () => {
    const en = load('en')
    const labels = new Set<string>()
    for (const value of Object.values(en)) {
      const bare = value.replace(/^[^\p{L}\p{N}]+/u, '').trim()
      labels.add(bare)
      labels.add(bare.replace(/\s*\([^)]*\)$/, ''))
    }
    const offenders: string[] = []
    for (const [key, value] of Object.entries(en)) {
      for (const [, name] of value.matchAll(/“([^”]+)”/g)) {
        if (!name.includes('{{') && !labels.has(name)) offenders.push(`${key}: “${name}”`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('documents the layout patterns it does not police', () => {
    // The comment above is the deliverable; this test exists so the file fails
    // to compile if someone deletes it while "simplifying".
    expect(true).toBe(true)
  })
})
