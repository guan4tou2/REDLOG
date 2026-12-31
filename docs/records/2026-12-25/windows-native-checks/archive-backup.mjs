// Spec 073 on Windows: archive and read-only open after a kill, the archive
// marker and the database's side files held by another process, the ACL of the
// archive's files, backup to another volume, restore, and a restore whose
// folder is held while it is renamed.
//
//   node archive-backup.mjs <repo> <home> <label>=<backupDir> [<label>=<backupDir> ...]
//
// <home> is a throwaway home. Nothing outside it and the backup folders is
// written. The first backup that succeeds is the one restored from in step 8.
// Each line of output is one JSON object.
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { launch, sleep } from '../../2026-12-24/windows-native-checks/harness.mjs'

const [repo, home, ...destArgs] = process.argv.slice(2)
const dests = destArgs.map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)])
const out = (step, data) => console.log(JSON.stringify({ step, ...data }))
const sha = (f) => { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 16) } catch (e) { return `unreadable:${e.code}` } }
const size = (f) => { try { return fs.statSync(f).size } catch { return null } }
const side = (dir) => Object.fromEntries(['timeline.db', 'timeline.db-wal', 'timeline.db-shm'].map((n) => [n, { bytes: size(path.join(dir, n)), sha: size(path.join(dir, n)) === null ? null : sha(path.join(dir, n)) }]))

// Another process holding `file` open, as a scanner or an indexer would.
// `share` is what it lets others do meanwhile: ReadWrite,Delete | Read | None.
async function hold(file, share) {
  const ps = spawn('powershell.exe', ['-NoProfile', '-Command',
    `$f=[IO.File]::Open('${file.replace(/'/g, "''")}','Open','Read',[IO.FileShare]'${share}'); [Console]::Out.WriteLine('held'); [Console]::Out.Flush(); Start-Sleep 600`],
  { stdio: ['ignore', 'pipe', 'pipe'] })
  let text = ''
  ps.stdout.on('data', (d) => { text += d }); ps.stderr.on('data', (d) => { text += d })
  for (let i = 0; i < 100 && !text.includes('held') && ps.exitCode === null; i++) await sleep(100)
  return { held: text.includes('held'), error: text.includes('held') ? null : text.trim().split('\n')[0]?.slice(0, 160), release: async () => { spawnSync('taskkill', ['/PID', String(ps.pid), '/T', '/F']); await sleep(400) } }
}
// Holds the first file that appears in a folder matching `prefix` under `root`,
// for `seconds`. A tight loop on purpose: the restore of a small project takes
// about 30 ms, and a scanner is there from the first byte.
function holdWhenItAppears(root, prefix, share, seconds) {
  const ps = spawn('powershell.exe', ['-NoProfile', '-Command',
    `$end=(Get-Date).AddSeconds(60); $done=$false; while(-not $done -and (Get-Date) -lt $end){ foreach($d in [IO.Directory]::GetDirectories('${root.replace(/'/g, "''")}','${prefix}*')){ try { $files=[IO.Directory]::GetFiles($d) } catch { $files=@() }; foreach($x in $files){ try { $f=[IO.File]::Open($x,'Open','Read',[IO.FileShare]'${share}'); [Console]::Out.WriteLine('held ' + [IO.Path]::GetFileName($x)); [Console]::Out.Flush(); Start-Sleep -Milliseconds ${Math.round(seconds * 1000)}; $f.Close(); [Console]::Out.WriteLine('released'); $done=$true; break } catch { } } if($done){ break } } }`],
  { stdio: ['ignore', 'pipe', 'ignore'] })
  let text = ''
  ps.stdout.on('data', (d) => { text += d })
  return { text: () => text.trim().replace(/\r?\n/g, ' | '), stop: () => spawnSync('taskkill', ['/PID', String(ps.pid), '/T', '/F']) }
}

const until = async (win, expr, ms = 60_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await win.evaluate(expr).catch(() => false)) return true; await sleep(300) } throw new Error(`timeout: ${expr}`) }
const start = async () => { const app = await launch(repo, home); const win = await app.page(/index\.html/); await until(win, `!!window.redlog && !!document.querySelector('[data-testid="project-picker"]')`); await win.evaluate(`localStorage.setItem('redlog-locale', 'en')`); return { app, win } }
const call = (win, expr) => win.evaluate(`(async () => { try { return { value: await (${expr}) } } catch (e) { return { threw: String(e && e.message || e).slice(0, 300) } } })()`)
const pick = (app, dir) => app.main.evaluate(`(() => { const { dialog } = process.mainModule.require('electron'); dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(dir)}] }); return true })()`)
const post = async (n) => {
  const port = fs.readFileSync(path.join(home, '.redlog', 'api-port'), 'utf8').trim(), token = fs.readFileSync(path.join(home, '.redlog', 'api-token'), 'utf8').trim()
  let ok = 0
  for (let i = 0; i < n; i++) {
    const r = await fetch(`http://127.0.0.1:${port}/api/events`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ agent_type: 'shell', data: { subtype: 'command_start', command: `echo arch-${i}`, command_id: `arch-${Date.now()}-${i}`, shell: 'bash', pid: 4242 } }), signal: AbortSignal.timeout(10000) }).catch(() => null)
    if (r?.ok) ok++
  }
  return ok
}
const rows = (win) => call(win, `window.redlog.events.queryPage({ limit: 200 }).then((r) => (r.rows ?? r.events ?? r.items ?? []).length)`)
const acl = (target) => spawnSync('icacls', [target], { encoding: 'utf8' }).stdout.split(/\r?\n/).map((l) => l.replace(target, '').trim()).filter((l) => l && !/^Successfully|^已成功/.test(l))
  .map((l) => l.replace(new RegExp(`\\b${(process.env.USERDOMAIN ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\\\${(process.env.USERNAME ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), '<operator>')
    // The computer's name and account SIDs stay out of the output.
    .replace(/S-1-5-21(?:-\d+)+/g, '<sid>').replace(/^(?!NT AUTHORITY\\|BUILTIN\\)[^\\:<]+\\/i, '<computer>\\'))

const name = `arch-native-${Date.now().toString(36)}`
let { app, win } = await start()
try {
  // ── 1. a project with rows, killed while open ────────────────────────────
  const made = await call(win, `window.redlog.project.create(${JSON.stringify(name)})`)
  const id = made.value?.id
  const dir = path.join(home, '.redlog', 'projects', id)
  const opened = await call(win, `window.redlog.project.open(${JSON.stringify(id)})`)
  await sleep(1500)
  const posted = await post(40)
  out('1 project open, rows written', { id: !!id, readOnly: opened.value?.readOnly ?? false, posted, files: side(dir) })
  app.kill(); await sleep(1500)
  const afterKill = side(dir)
  out('1 app killed with the project open', { files: afterKill })

  // ── 2. archive it, open it read-only, close: are the bytes the same? ─────
  ;({ app, win } = await start())
  const archived = await call(win, `window.redlog.project.archive(${JSON.stringify(id)})`)
  out('2 archive', { archivedAt: !!archived.value?.archivedAt, threw: archived.threw, marker: size(path.join(dir, 'ARCHIVED')), log: size(path.join(dir, 'archive-log.jsonl')), files: side(dir) })
  const beforeOpen = side(dir)
  const ro = await call(win, `window.redlog.project.open(${JSON.stringify(id)})`)
  await sleep(1500)
  const seen = await rows(win)
  out('2 read-only open', { readOnly: ro.value?.readOnly, threw: ro.threw, rows: seen.value, rowsThrew: seen.threw, whileOpen: side(dir) })
  const wr = await post(1)
  out('2 a write through the local API while read-only', { accepted: wr })
  await call(win, `window.redlog.project.close()`); await sleep(1500)
  const afterClose = side(dir)
  out('2 closed', { files: afterClose, unchanged: Object.fromEntries(Object.keys(beforeOpen).map((k) => [k, beforeOpen[k].sha === afterClose[k].sha && beforeOpen[k].bytes === afterClose[k].bytes])) })

  // ── 3. read-only open while another process holds a side file ────────────
  for (const target of ['timeline.db-shm', 'timeline.db-wal', 'timeline.db']) {
    for (const share of ['ReadWrite,Delete', 'Read', 'None']) {
      if (size(path.join(dir, target)) === null) { out('3 read-only open, file held', { target, share, skipped: 'the file is not on disk' }); continue }
      const before = side(dir)
      const h = await hold(path.join(dir, target), share)
      if (!h.held) { out('3 read-only open, file held', { target, share, holder: h.error }); await h.release(); continue }
      const o = await call(win, `window.redlog.project.open(${JSON.stringify(id)})`)
      await sleep(1200)
      const active = await call(win, `window.redlog.project.active()`)
      const n = active.value ? await rows(win) : { value: null }
      if (active.value) { await call(win, `window.redlog.project.close()`); await sleep(1000) }
      await h.release()
      const after = side(dir)
      out('3 read-only open, file held', { target, share, opened: !!o.value && !o.value.cancelled, readOnly: o.value?.readOnly, answer: o.value === null ? 'null' : o.value?.cancelled ? 'cancelled' : o.threw ?? 'project', rows: n.value,
        unchanged: before['timeline.db'].sha === after['timeline.db'].sha && before['timeline.db-wal'].sha === after['timeline.db-wal'].sha })
    }
  }

  // ── 4. the ACL of the archive's files ────────────────────────────────────
  out('4 ACL', { projectsRoot: acl(path.join(home, '.redlog', 'projects')), project: acl(dir), 'ARCHIVED': acl(path.join(dir, 'ARCHIVED')), 'archive-log.jsonl': acl(path.join(dir, 'archive-log.jsonl')), 'timeline.db': acl(path.join(dir, 'timeline.db')) })

  // ── 5. unarchive while the marker is held ────────────────────────────────
  const logLines = () => fs.readFileSync(path.join(dir, 'archive-log.jsonl'), 'utf8').trim().split('\n').map((l) => { const e = JSON.parse(l); return e.code ? `${e.action}(${e.code})` : e.action })
  for (const share of ['Read', 'None', 'ReadWrite,Delete']) {
    const h = await hold(path.join(dir, 'ARCHIVED'), share)
    const u = await call(win, `window.redlog.project.unarchive(${JSON.stringify(id)})`)
    await sleep(600)
    const listed = await call(win, `window.redlog.project.list().then((l) => l.find((p) => p.id === ${JSON.stringify(id)}))`)
    out('5 unarchive, marker held', { share, holder: h.held ? 'held' : h.error, answer: u.threw ? `threw: ${u.threw.replace(/'[^']*ARCHIVED'/, "'<project>\\ARCHIVED'")}` : u.value === null ? 'null' : `project, archivedAt=${u.value.archivedAt ?? 'none'}`,
      markerOnDiskWhileHeld: fs.existsSync(path.join(dir, 'ARCHIVED')), listedAsArchived: listed.value?.archivedAt !== undefined, log: logLines() })
    await h.release()
    out('5 after the holder let go', { share, markerOnDisk: fs.existsSync(path.join(dir, 'ARCHIVED')), listedAsArchived: (await call(win, `window.redlog.project.list().then((l) => l.find((p) => p.id === ${JSON.stringify(id)}))`)).value?.archivedAt !== undefined })
    // back to archived for the next round, whatever happened
    if (!fs.existsSync(path.join(dir, 'ARCHIVED'))) await call(win, `window.redlog.project.archive(${JSON.stringify(id)})`)
  }
  const plain = await call(win, `window.redlog.project.unarchive(${JSON.stringify(id)})`)
  out('5 unarchive, nothing held', { answer: plain.threw ?? (plain.value === null ? 'null' : 'project'), markerOnDisk: fs.existsSync(path.join(dir, 'ARCHIVED')), log: logLines() })

  // ── 6. backup: this volume, then another ─────────────────────────────────
  const backups = []
  for (const [label, dest] of dests) {
    fs.mkdirSync(dest, { recursive: true })
    await pick(app, dest)
    const t = Date.now()
    const b = await call(win, `window.redlog.project.backup(${JSON.stringify(id)})`)
    const left = fs.readdirSync(dest)
    const fsOf = await app.main.evaluate(`(async () => { try { const s = await process.mainModule.require('fs/promises').statfs(${JSON.stringify(dest)}); return { freeGB: Math.round(Number(s.bavail) * Number(s.bsize) / 2 ** 30) } } catch (e) { return { statfs: e.code ?? e.message } } })()`)
    out('6 backup', { label, statfs: fsOf, ok: b.value?.ok, reason: b.value?.reason, detail: b.value?.detail, threw: b.threw, files: b.value?.files, bytes: b.value?.bytes, ms: Date.now() - t,
      partialLeft: left.filter((n) => n.endsWith('.partial')), folders: left.length, manifest: b.value?.path ? fs.existsSync(path.join(b.value.path, 'redlog-backup.json')) : null })
    if (b.value?.ok) backups.push({ label, path: b.value.path })
  }

  // ── 7. restore over a deleted project; the restored project records ──────
  const projects = path.join(home, '.redlog', 'projects')
  for (const b of backups) {
    const del = await call(win, `window.redlog.project.delete(${JSON.stringify(id)})`)
    await sleep(800)
    await pick(app, b.path)
    const r = await call(win, `window.redlog.project.restore()`)
    const left = fs.readdirSync(projects).filter((n) => n.startsWith('.restore-'))
    const rid = r.value?.project?.id
    let recorded = null, readOnly = null, before = null, after = null
    if (rid) {
      const o = await call(win, `window.redlog.project.open(${JSON.stringify(rid)})`); await sleep(1500)
      readOnly = o.value?.readOnly ?? false
      before = (await rows(win)).value; recorded = await post(3); await sleep(800); after = (await rows(win)).value
      await call(win, `window.redlog.project.close()`); await sleep(1200)
    }
    out('7 restore', { from: b.label, deletedFirst: del.value, ok: r.value?.ok, reason: r.value?.reason, detail: r.value?.detail, threw: r.threw, sameId: rid === id, files: r.value?.files, signingKey: r.value?.signingKey?.kind, restoreFoldersLeft: left,
      opened: rid ? { readOnly, rowsBefore: before, posted: recorded, rowsAfter: after } : null, acl: rid ? acl(path.join(projects, rid)) : null })
  }

  // ── 8. restore while a file in its new folder is held, as a scanner would ─
  if (backups[0]) {
    for (const [share, seconds] of [['ReadWrite,Delete', 1.5], ['Read', 1.5], ['ReadWrite,Delete', 12]]) {
      await call(win, `window.redlog.project.delete(${JSON.stringify(id)})`); await sleep(800)
      const watcher = holdWhenItAppears(projects, '.restore-', share, seconds)
      await sleep(1500)
      await pick(app, backups[0].path)
      const t = Date.now()
      const r = await call(win, `window.redlog.project.restore()`)
      const ms = Date.now() - t
      const now = fs.readdirSync(projects)
      const list = await call(win, `window.redlog.project.list().then((l) => l.length)`)
      out('8 restore, a file in the new folder held', { share, heldSeconds: seconds, holder: watcher.text() || 'never caught a file', ms, ok: r.value?.ok, reason: r.value?.reason,
        detail: r.value?.detail?.replace(/'[^']*\\\.restore-[^']*'/g, "'<projects>\\.restore-…'").slice(0, 240), threw: r.threw?.slice(0, 200),
        restoreFoldersLeft: now.filter((n) => n.startsWith('.restore-')).length, projectFolder: now.includes(id), projectListLoads: list.threw ? `threw: ${list.threw.slice(0, 120)}` : list.value })
      await sleep(Math.max(0, seconds * 1000 - ms) + 1500); watcher.stop()
      if (!fs.readdirSync(projects).includes(id)) {
        await pick(app, backups[0].path)
        const again = await call(win, `window.redlog.project.restore()`)
        out('8 restore again, nothing held', { ok: again.value?.ok, reason: again.value?.reason, threw: again.threw?.slice(0, 200), restoreFoldersLeft: fs.readdirSync(projects).filter((n) => n.startsWith('.restore-')).length })
      }
    }
  }
} catch (e) { out('ERROR', { message: String(e?.message ?? e).slice(0, 400) }) } finally { out('exit', { how: await app.quit() }) }
