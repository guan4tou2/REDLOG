// Same browser, fixtures and fonts on both sides, and the same dependency tree
// unless the base's lockfile differs: then the base gets its own install, so a
// package this branch removed (or added) still resolves for the side that
// imports it. The reviewed screenshots in baselines/ are independent and are
// never written by this tool.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from '@playwright/test'
import { build, preview } from 'vite'
import config from './vite.config.mjs'
import { checkPicker, judgePicker, measureInterleaved } from './picker-performance.mjs'

const base = execFileSync('git', ['rev-parse', '--verify', '--end-of-options',
  (process.argv[2] || 'origin/main') + '^{commit}'], { encoding: 'utf8' }).trim()
const output = resolve('test-results/visual-comparison')
mkdirSync(output, { recursive: true })
const temp = mkdtempSync(resolve(output, 'source-'))
const scenes = [
  ['focus', 'lang=en', 800],
  ['picker', 'view=picker&lang=zh-TW', 800],
  ['settings', 'view=settings&lang=zh-TW&scale=1.4', 390],
  ['display', 'view=general&lang=zh-TW&scale=1.4', 390],
  ['empty', 'view=empty&lang=en&scale=1.4', 390],
  ['about', 'view=about&lang=en', 800]
]

/** Build one side's renderer and serve it; the caller closes the server.
 *  React stays one copy, the preview's, when the base has its own install. */
async function serve(dir, side) {
  const options = {
    ...config, configFile: false, logLevel: 'error',
    resolve: { alias: { '@ui': resolve(dir, 'src/renderer/src') }, dedupe: ['react', 'react-dom'] },
    build: { ...config.build, outDir: resolve(temp, side) },
    preview: { host: '127.0.0.1', port: 0 }
  }
  await build(options)
  return preview(options)
}

/** The picker measured on both sides in turns, per size. A tail measures a
 *  fresh set of pairs and judges that; the first set stays under `attempts`. */
async function measure(browser, origins) {
  const before = []
  const after = []
  const log = (side, r) => console.log(side, r.width, r.scale, 'rows', r.rows, 'median ms', r.medianMs, 'p90 ms', r.p90Ms,
    'p95 ms', r.p95Ms, 'heap bytes', r.heapBytes, r.judgement ? r.judgement.verdict : '')
  for (const [width, scale] of [[800, 1], [800, 1.4], [390, 1.4]]) {
    let pair = await measureInterleaved(browser, origins, width, scale)
    pair.current.judgement = judgePicker(pair.base, pair.current)
    if (pair.current.judgement.verdict === 'tail') {
      log('before', pair.base)
      log('after', pair.current)
      const first = pair
      pair = await measureInterleaved(browser, origins, width, scale)
      pair.current.judgement = judgePicker(pair.base, pair.current)
      pair.current.attempts = [{ base: first.base, current: first.current }]
    }
    log('before', pair.base)
    log('after', pair.current)
    before.push(pair.base)
    after.push(pair.current)
  }
  return { before, after }
}

async function screenshots(browser, origin, side) {
  for (const [name, query, width] of scenes) {
    const page = await browser.newPage({ viewport: { width, height: 500 }, reducedMotion: 'reduce' })
    await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
    await page.goto(origin + '?' + query)
    await page.locator('main').waitFor({ timeout: 5000 })
    // `settings-content` is in both the list-and-page Settings and the sheet
    // (C3.4), so a base from before the sheet is captured too.
    if (name === 'settings') await page.getByTestId('settings-content').waitFor({ timeout: 5000 })
    if (name === 'picker') await page.getByRole('option').first().waitFor({ timeout: 5000 })
    if (name === 'focus' || name === 'picker') {
      await page.keyboard.press('Tab')
      await page.keyboard.press('Tab')
    }
    if (name === 'about') await page.locator('input[type=checkbox]').waitFor({ timeout: 5000 })
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    await page.screenshot({ path: resolve(output, name + '-' + side + '.png'), animations: 'disabled', caret: 'hide' })
    await page.close()
  }
}

const browser = await chromium.launch({ args: ['--enable-precise-memory-info'] })
try {
  const archive = execFileSync('git', ['archive', base, 'src'], { maxBuffer: 32 * 1024 * 1024 })
  // Let Node set the directory. Git Bash tar cannot parse a native Windows
  // drive path passed to -C.
  execFileSync('tar', ['-xf', '-'], { input: archive, cwd: temp })
  // The base's sources resolve packages from the nearest node_modules, so an
  // install inside `temp` is the one they use; the preview entry keeps this tree's.
  const lockChanged = (() => {
    try { execFileSync('git', ['diff', '--quiet', base, 'HEAD', '--', 'package.json', 'package-lock.json']); return false } catch { return true }
  })()
  if (lockChanged) {
    const manifest = execFileSync('git', ['archive', base, 'package.json', 'package-lock.json'], { maxBuffer: 32 * 1024 * 1024 })
    execFileSync('tar', ['-xf', '-'], { input: manifest, cwd: temp })
    console.log('base lockfile differs: installing its dependencies for the base side')
    execFileSync('npm', ['ci', '--ignore-scripts', '--no-fund', '--no-audit'], { cwd: temp, stdio: 'inherit', shell: process.platform === 'win32' })
  }
  // Both sides served at once, so measure() can take them in turns.
  const servers = {}
  let before, after
  try {
    servers.base = await serve(temp, 'before')
    servers.current = await serve('.', 'after')
    const origins = { base: servers.base.resolvedUrls.local[0], current: servers.current.resolvedUrls.local[0] }
    ;({ before, after } = await measure(browser, origins))
    await screenshots(browser, origins.base, 'before')
    await screenshots(browser, origins.current, 'after')
  } finally {
    for (const server of Object.values(servers)) await server.close()
  }
  writeFileSync(resolve(output, 'picker-performance.json'), JSON.stringify({ base, before, after }, null, 2))
  const page = await browser.newPage()
  const sections = []
  for (const [name] of scenes) {
    const files = ['before', 'after'].map(side => resolve(output, name + '-' + side + '.png'))
    await page.setContent('<input type="file" multiple>')
    await page.locator('input').setInputFiles(files)
    const { diff, changed } = await page.locator('input').evaluate(async input => {
      const [a, b] = await Promise.all([...input.files].map(file => createImageBitmap(file)))
      const canvas = document.createElement('canvas')
      canvas.width = a.width
      canvas.height = a.height
      const ctx = canvas.getContext('2d')
      ctx.drawImage(a, 0, 0)
      ctx.globalCompositeOperation = 'difference'
      ctx.drawImage(b, 0, 0)
      const pixels = ctx.getImageData(0, 0, a.width, a.height).data
      let changed = 0
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] || pixels[i + 1] || pixels[i + 2]) changed++
      }
      return { diff: canvas.toDataURL().split(',')[1], changed }
    })
    writeFileSync(resolve(output, name + '-diff.png'), Buffer.from(diff, 'base64'))
    console.log(name, changed, 'changed pixels against', base.slice(0, 8))
    const title = { focus: '鍵盤焦點', picker: '專案搜尋', display: '介面縮放', empty: '空白狀態', about: '關於' }[name]
    sections.push(`<section><h2>${title} <small>${changed.toLocaleString('en')} px</small></h2><div>
      ${['before', 'after', 'diff'].map((side, i) => {
        const label = ['變更前', '變更後', '像素差異'][i]
        const file = name + '-' + side + '.png'
        return `<figure><figcaption>${label}</figcaption><a href="${file}"><img src="${file}" alt="${title} · ${label}"></a></figure>`
      }).join('')}
    </div></section>`)
  }
  writeFileSync(resolve(output, 'index.html'), `<!doctype html><html lang="zh-TW">
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>共用元件比對</title><style>
    body{font:15px system-ui;color:#eee;background:#121214;margin:3vw}h2{margin:2em 0 .75em}
    small,figcaption{font:14px system-ui;color:#bebec8}div{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}
    figure{margin:0}img{display:block;max-width:100%;margin-top:8px;outline:1px solid #4a4a53}
    @media(max-width:800px){div{grid-template-columns:1fr}}
    </style><h1>共用元件比對 <small>基準 ${base.slice(0, 8)}</small></h1>${sections.join('')}</html>`)
  checkPicker(before, after)
} finally {
  await browser.close()
  rmSync(temp, { recursive: true, force: true })
}
