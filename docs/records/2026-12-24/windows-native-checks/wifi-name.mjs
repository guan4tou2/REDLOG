// Does the app show the Wi-Fi network's name on this Windows machine?
// The name itself is not printed: only its length and whether it equals what
// Windows reports for the adapter.
import { execSync } from 'node:child_process'
import { launch, openProject, sleep } from './harness.mjs'
const [repo, home] = process.argv.slice(2)
const os = /^\s*SSID\s*:(.*)$/m.exec(execSync('netsh wlan show interfaces', { encoding: 'utf8' }))?.[1].trim() ?? ''
const app = await launch(repo, home)
try {
  const win = await app.page(/index\.html/)
  await openProject(win, 'win-native')
  if (!(await win.evaluate(`window.redlog.overlay.isVisible()`))) { await win.evaluate(`window.redlog.overlay.toggle()`); await sleep(1500) }
  const hud = await app.page(/overlay\.html/)
  const look = async (label) => {
    const link = (await win.evaluate(`window.redlog.ip.getStatus()`))?.link
    const hudText = await hud.evaluate(`document.querySelector('[data-testid="hud-link"]')?.textContent ?? null`)
    console.log(label, JSON.stringify({ type: link?.type, nameLength: link?.name?.length ?? null, nameIsWhatWindowsReports: !!link?.name && link.name === os,
      hudShows: hudText === null ? null : hudText === os && os ? '<the network name>' : hudText }))
  }
  const cfg = await win.evaluate(`window.redlog.config.get()`)
  console.log('setting at start', cfg.network.showWifiName, '| Windows reports a name:', os.length > 0)
  await sleep(4000); await look('off:')
  console.log('patch', JSON.stringify(await win.evaluate(`window.redlog.config.patch({ ops: [{ path: ['network', 'showWifiName'], value: true, base: false }] })`)).slice(0, 120))
  for (let i = 0; i < 10; i++) { await sleep(2000); const l = (await win.evaluate(`window.redlog.ip.getStatus()`))?.link; if (l?.name) break }
  await look('on:')
  await win.evaluate(`window.redlog.config.patch({ ops: [{ path: ['network', 'showWifiName'], value: false, base: true }] })`)
  await sleep(2500); await look('off again:')
} catch (e) { console.log('ERROR', e.message) } finally { console.log('exit:', await app.quit()) }
