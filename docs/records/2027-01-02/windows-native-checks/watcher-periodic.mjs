// #4 file-watcher gap rows, and #319 steps 1 and 3 (periodic screenshots).
// node watcher-periodic.mjs <repo> <home>. Frames of this screen are written
// under <home>; the script counts them and never opens them.
import fs from 'node:fs'
import path from 'node:path'
import { launch, openProject, sleep } from '../../2026-12-24/windows-native-checks/harness.mjs'
const [repo, home] = process.argv.slice(2)
const watched = path.join(home, 'watched'); fs.mkdirSync(watched, { recursive: true })
const app = await launch(repo, home, { inspectPort: 9421, cdpPort: 9422 })
try {
  const win = await app.page(/index\.html/); await openProject(win, 'watch')
  const rows = (type) => win.evaluate(`window.redlog.events.queryPage({ agentType: ${JSON.stringify(type)}, limit: 300 }).then((r) => r.items.map((e) => ({ ts: e.timestamp, ...e.data })).sort((a, b) => a.ts - b.ts))`)
  const save = (js) => win.evaluate(`(async () => { const c = await window.redlog.config.get(); ${js}; return await window.redlog.config.save(c) })()`)
  const gaps = async () => (await rows('system')).filter((d) => /^capture_source_/.test(d.subtype)).map((d) => JSON.stringify(d))
  const files = async () => JSON.stringify((await rows('file_transfer')).map((d) => [d.subtype ?? d.action ?? d.event, path.basename(String(d.path ?? d.file ?? d.filename ?? ''))]))
  console.log('save', await save(`c.fileWatcher = { ...(c.fileWatcher ?? {}), watchPaths: [${JSON.stringify(watched)}] }; c.optionalCapture = { ...(c.optionalCapture ?? {}), fileWatcher: true }; c.screenshot = { ...c.screenshot, periodic: { enabled: true, intervalSec: 10, diffThreshold: 0 } }`))
  await sleep(4000)
  fs.writeFileSync(path.join(watched, 'a.txt'), '1'); await sleep(3000); console.log('files', await files())
  fs.rmSync(watched, { recursive: true, force: true }); console.log('folder gone', !fs.existsSync(watched)); await sleep(6000)
  console.log('gaps after delete', await gaps())
  fs.mkdirSync(watched); await sleep(8000); fs.writeFileSync(path.join(watched, 'b.txt'), '2'); await sleep(4000)
  console.log('gaps after restore', await gaps()); console.log('files', await files())
  const shots = () => { const out = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/_periodic\./.test(e.name)) out.push(fs.statSync(p).size) } }; walk(path.join(home, '.redlog', 'projects')); return out }
  // No frame is taken while the screen is locked: `suspended`, `locked` is then
  // the answer, and the frame counts below say nothing.
  console.log('periodic state', await win.evaluate(`window.redlog.capture.health().then((h) => { let found = null; JSON.stringify(h, (k, v) => { if (k === 'periodic' && v?.state) found = v; return v }); return JSON.stringify(found) })`))
  console.log('periodic frames', shots().length, 'sizes KB', shots().map((s) => Math.round(s / 1024)).join(','), 'rows', (await rows('screenshot')).filter((d) => d.trigger === 'periodic').length)
  await win.evaluate('window.redlog.recording.toggle()'); await sleep(1500); const at = shots().length; await sleep(22000)
  console.log('paused 22 s: new frames', shots().length - at)
  await win.evaluate('window.redlog.recording.toggle()'); await sleep(13000); console.log('resumed 13 s: new frames', shots().length - at)
} catch (e) { console.log('ERROR', e.stack) } finally { console.log('exit:', await app.quit()) }
