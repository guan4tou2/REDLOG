// Spec 073 FR-032: the `file:` URI of an archived project's immutable open
// (src/core/db/sqlite-uri.ts), and that turning URIs on changes no other open.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { requires } from './helpers/requires'
import { archivedOpenTarget, immutableFileUri, walHasNoFrames } from '../src/core/db/sqlite-uri'

const sqlite = requires('better-sqlite3')

describe('immutableFileUri', () => {
  it.each([
    ['a plain path', '/home/op/projects/p1/timeline.db', 'file:/home/op/projects/p1/timeline.db?immutable=1'],
    ['a space', '/home/op/my projects/timeline.db', 'file:/home/op/my%20projects/timeline.db?immutable=1'],
    ['a #', '/home/op/lab #2/timeline.db', 'file:/home/op/lab%20%232/timeline.db?immutable=1'],
    ['a ?', '/home/op/why?/timeline.db', 'file:/home/op/why%3F/timeline.db?immutable=1'],
    ['a %', '/home/op/100%/timeline.db', 'file:/home/op/100%25/timeline.db?immutable=1'],
    ['an already encoded-looking %20', '/home/op/a%20b/timeline.db', 'file:/home/op/a%2520b/timeline.db?immutable=1'],
    ['non-ASCII', '/home/op/封存/timeline.db', 'file:/home/op/%E5%B0%81%E5%AD%98/timeline.db?immutable=1'],
    ['an &, an = and a +, which SQLite would read as query syntax only after the ?', '/home/op/a&b=c+d/timeline.db', 'file:/home/op/a%26b%3Dc%2Bd/timeline.db?immutable=1']
  ])('POSIX, %s', (_case, input, uri) => {
    expect(immutableFileUri(input, 'linux')).toBe(uri)
    expect(immutableFileUri(input, 'darwin')).toBe(uri)
  })

  it.each([
    ['a drive', 'C:\\Users\\op\\.redlog\\projects\\p1\\timeline.db', 'file:/C:/Users/op/.redlog/projects/p1/timeline.db?immutable=1'],
    ['a drive and a space', 'D:\\Red Team\\timeline.db', 'file:/D:/Red%20Team/timeline.db?immutable=1'],
    ['a drive, # and non-ASCII', 'C:\\案件 #3\\timeline.db', 'file:/C:/%E6%A1%88%E4%BB%B6%20%233/timeline.db?immutable=1'],
    ['forward slashes', 'C:/Users/op/timeline.db', 'file:/C:/Users/op/timeline.db?immutable=1']
  ])('Windows, %s', (_case, input, uri) => {
    expect(immutableFileUri(input, 'win32')).toBe(uri)
  })

  it('gives null for a Windows UNC path: SQLite refuses a URI authority', () => {
    expect(immutableFileUri('\\\\server\\share\\p1\\timeline.db', 'win32')).toBeNull()
  })

  it('gives null for a name with a lone surrogate, which has no UTF-8 encoding', () => {
    expect(immutableFileUri('/home/op/\uD800/timeline.db', 'linux')).toBeNull()
  })
})

describe('walHasNoFrames', () => {
  let dir = ''
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-wal-frames-')) })
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  it('is true without a -wal, with an empty one and with a header-only one; false once a frame follows', () => {
    const db = path.join(dir, 'timeline.db')
    expect(walHasNoFrames(db)).toBe(true)
    fs.writeFileSync(`${db}-wal`, '')
    expect(walHasNoFrames(db)).toBe(true)
    fs.writeFileSync(`${db}-wal`, Buffer.alloc(32))
    expect(walHasNoFrames(db)).toBe(true)
    fs.writeFileSync(`${db}-wal`, Buffer.alloc(32 + 24 + 4096))
    expect(walHasNoFrames(db)).toBe(false)
    expect(archivedOpenTarget(db)).toBe(db)
  })
})

sqlite.describe('opening through the URI, with URIs on', () => {
  let dir = ''
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-sqlite-uri-')) })
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  const names = ['plain', 'a space', 'lab #2', '100%', 'a%20b', '封存', ...(process.platform === 'win32' ? [] : ['why?'])]

  it.each(names)('reads the database in a folder named "%s" and creates no file', async (name) => {
    const Database = (await import('better-sqlite3')).default
    const folder = path.join(dir, name)
    fs.mkdirSync(folder)
    const file = path.join(folder, 'timeline.db')
    const writer = new Database(file)
    writer.pragma('journal_mode = WAL')
    writer.exec('CREATE TABLE t (a INTEGER); INSERT INTO t VALUES (1), (2), (3)')
    writer.close()
    expect(fs.readdirSync(folder)).toEqual(['timeline.db'])

    const target = archivedOpenTarget(file)
    expect(target.startsWith('file:')).toBe(true)
    const reader = new Database(target, { readonly: true, fileMustExist: true })
    expect((reader.prepare('SELECT COUNT(*) AS n FROM t').get() as { n: number }).n).toBe(3)
    expect(fs.readdirSync(folder)).toEqual(['timeline.db'])
    reader.close()
    expect(fs.readdirSync(folder)).toEqual(['timeline.db'])
    // Nothing was made beside the folder either, as a misread URI would.
    expect(fs.readdirSync(dir).sort()).toEqual([name])
  })

  // URIs are parsed only in a name that starts with `file:`; every other open
  // in src/ passes ':memory:' or an absolute path, so it is a plain name.
  it.each(names)('a plain path to a folder named "%s" still opens that file, read and write', async (name) => {
    const Database = (await import('better-sqlite3')).default
    const folder = path.join(dir, name)
    fs.mkdirSync(folder)
    const file = path.join(folder, 'plain.db')
    const handle = new Database(file)
    handle.exec('CREATE TABLE t (a INTEGER); INSERT INTO t VALUES (1)')
    handle.close()
    expect(fs.readdirSync(folder)).toEqual(['plain.db'])
    expect(fs.readdirSync(dir).sort()).toEqual([name])
  })

  it('every `new Database(` in src/ is given :memory:, a path or the archived open target, never a `file:` literal', () => {
    const root = path.resolve(__dirname, '..', 'src')
    const offenders: string[] = []
    const walk = (d: string): void => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/\.tsx?$/.test(entry.name) && !full.endsWith(path.join('db', 'sqlite-uri.ts'))) {
          const text = fs.readFileSync(full, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
          if (/['"`]file:/.test(text) && /better-sqlite3/.test(text)) offenders.push(path.relative(root, full))
        }
      }
    }
    walk(root)
    expect(offenders).toEqual([])
  })
})
