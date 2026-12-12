// The same fixture and browser run against both source trees in compare.mjs.
// Measure input dispatch through forced layout, not GPU presentation or RSS.
export async function measurePicker(browser, origin, width, scale) {
  const page = await browser.newPage({
    viewport: { width, height: 500 }, deviceScaleFactor: 2, reducedMotion: 'reduce'
  })
  try {
    await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
    await page.goto(origin + '?view=picker&lang=zh-TW&many&scale=' + scale)
    await page.getByRole('option').first().waitFor({ timeout: 5000 })
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    await page.getByRole('searchbox').focus()
    const sample = n => page.evaluate(async count => {
      const field = document.querySelector('input[type=search]')
      const list = document.querySelector('[role=listbox]')
      const status = document.querySelector('[data-testid=project-search-count]')
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
      const times = []
      for (let i = 0; i < count; i++) {
        for (const value of ['春', '春季排版 200', '']) {
          await frame()
          const start = performance.now()
          set.call(field, value)
          field.dispatchEvent(new Event('input', { bubbles: true }))
          await Promise.resolve()
          const height = list.scrollHeight
          const elapsed = performance.now() - start
          if (!value) {
            if (status.textContent !== '200' || height <= list.clientHeight || !list.querySelector('[role=option]')) {
              throw new Error('List missing at the end of the measured layout')
            }
            times.push(elapsed)
          } else if (value.endsWith('200') && list.querySelectorAll('[role=option]').length !== 1) {
            throw new Error('Search did not narrow to one result')
          }
        }
      }
      await frame()
      await frame()
      return times.sort((a, b) => a - b).map(ms => Number(ms.toFixed(2)))
    }, n)
    const heap = async () => {
      await page.requestGC()
      return page.evaluate(() => performance.memory.usedJSHeapSize)
    }
    await sample(4)
    const before = await heap()
    const times = await sample(20)
    const after = await heap()
    const dom = await page.evaluate(() => ({
      elements: document.querySelectorAll('*').length,
      rows: document.querySelectorAll('[role=option]').length
    }))
    return { width, scale, ...dom, heapBytes: after, heapDelta: after - before,
      medianMs: (times[9] + times[10]) / 2, p95Ms: times[18], times }
  } finally {
    await page.close()
  }
}

export function checkPicker(before, after) {
  for (const [index, current] of after.entries()) {
    const base = before[index]
    // Allow headroom for slower hosted runners. A drop below the target
    // frame rate only fails CI if it is also a material regression.
    const limit = Math.min(100, Math.max(16.7, base.p95Ms * 1.5))
    if (current.p95Ms > limit || current.heapDelta > 1024 ** 2 ||
        current.heapBytes > base.heapBytes + 1024 ** 2 || current.rows > 40 ||
        current.elements > 850) {
      throw new Error('Picker performance regression: ' + JSON.stringify({ base, current, limit }))
    }
  }
}
