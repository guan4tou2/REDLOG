// #37: CPU of the HUD renderer and of the GPU process with the main window
// hidden, alternating "recording" (A) and "exposed" (B), then the HUD hidden (C).
// The app's own ip:status broadcasts to the HUD are held back for the run: one
// of them replaces the state under measurement (the first run lost its
// "exposed" segments that way). REDUCED=1 measures each state with motion on
// and then with prefers-reduced-motion emulated on the HUD page.
// CPU is the growth of each process's cumulative CPU seconds over the segment,
// as a percentage of ONE core. node hud-cpu.mjs <repo> <home> [segmentSeconds] [rounds]
import { launch, openProject, sleep } from './harness.mjs'
const [repo, home, segArg, roundsArg] = process.argv.slice(2)
const SEG = Number(segArg ?? 20) * 1000
const ROUNDS = Number(roundsArg ?? 2)
const app = await launch(repo, home)
try {
  const win = await app.page(/index\.html/)
  await openProject(win, 'win-native')
  if (!(await win.evaluate(`window.redlog.overlay.isVisible()`))) { await win.evaluate(`window.redlog.overlay.toggle()`); await sleep(1500) }
  const hud = await app.page(/overlay\.html/)
  const M = `const { app, BrowserWindow } = process.mainModule.require('electron'); const wins = BrowserWindow.getAllWindows(); const ov = wins.find((w) => /overlay\\.html/.test(w.webContents.getURL())); const mw = wins.find((w) => /index\\.html/.test(w.webContents.getURL()));`
  const pids = await app.main.evaluate(`(() => { ${M} return { hud: ov.webContents.getOSProcessId(), main: mw.webContents.getOSProcessId(), cores: process.mainModule.require('os').cpus().length, hudBounds: ov.getBounds(), hudVisible: ov.isVisible() } })()`)
  console.log('setup', JSON.stringify({ ...pids, reducedMotion: await hud.evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`), hudHidden: await hud.evaluate(`document.hidden`) }))
  await app.main.evaluate(`(() => { ${M} mw.hide(); return true })()`)
  await app.main.evaluate(`(() => { ${M} const wc = ov.webContents; const orig = wc.send.bind(wc); globalThis.__hudSend = orig; globalThis.__dropped = 0; wc.send = (ch, ...rest) => { if (ch === 'ip:status') { globalThis.__dropped++; return } return orig(ch, ...rest) }; return true })()`)
  await sleep(3000)
  const sample = () => app.main.evaluate(`(() => { ${M} return app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, name: m.name ?? '', cum: m.cpu.cumulativeCPUUsage ?? null, pct: m.cpu.percentCPUUsage })) })()`)
  const label = (m) => m.pid === pids.hud ? 'hudRenderer' : m.pid === pids.main ? 'mainRenderer' : m.type === 'Browser' ? 'mainProcess' : m.type === 'GPU' ? 'gpu' : `${m.type}:${m.name}`.slice(0, 22)
  const push = (ipSafety) => app.main.evaluate(`(() => { globalThis.__hudSend('ip:status', { offline: false, externalIP: '203.0.113.7', internalIP: '10.0.0.5', ipSafety: ${JSON.stringify(ipSafety)}, lastCheck: Date.now(), error: null, settling: false }); return true })()`)
  const hudState = () => hud.evaluate(`({ hidden: document.hidden, alarm: document.querySelector('[data-alarm]')?.getAttribute('data-alarm') ?? null, text: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 90) })`)
  const segment = async (name, ipSafety, hudShown = true) => {
    await app.main.evaluate(`(() => { ${M} if (${hudShown}) ov.showInactive(); else ov.hide(); return true })()`)
    if (ipSafety) await push(ipSafety)
    await sleep(2500)
    const before = await sample(); const t0 = Date.now()
    const seen = new Set()
    await sleep(SEG)
    const after = await sample(); const wall = (Date.now() - t0) / 1000
    for (let i = 0; i < 4; i++) { seen.add(String((await hudState()).alarm)); await sleep(300) }
    const row = { segment: name, wallS: +wall.toFixed(1), alarmSeen: [...seen] }
    for (const a of after) { const b = before.find((x) => x.pid === a.pid); if (b && a.cum !== null && b.cum !== null) row[label(a)] = +(((a.cum - b.cum) / wall) * 100).toFixed(2) }
    row.text = (await hudState()).text.slice(0, 12)
    row.reducedMotion = await hud.evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`)
    row.dropped = await app.main.evaluate(`globalThis.__dropped`)
    console.log(JSON.stringify(row))
  }
  if (process.env.REDUCED === '1') {
    // each state with motion on, then with prefers-reduced-motion emulated on the HUD page
    const motion = (reduce) => hud.send('Emulation.setEmulatedMedia', { features: reduce ? [{ name: 'prefers-reduced-motion', value: 'reduce' }] : [] })
    for (let r = 0; r < ROUNDS; r++) {
      await motion(false); await segment('A recording', 'safe')
      await motion(true); await segment('A recording, reduced motion', 'safe')
      await motion(false); await segment('B exposed', 'exposed')
      await motion(true); await segment('B exposed, reduced motion', 'exposed')
    }
    await motion(false)
  } else {
    for (let r = 0; r < ROUNDS; r++) { await segment('A recording', 'safe'); await segment('B exposed', 'exposed') }
    await segment('C HUD hidden', null, false)
    await segment('A recording', 'safe')
  }
} catch (e) { console.log('ERROR', e.message) } finally { console.log('exit:', await app.quit()) }
