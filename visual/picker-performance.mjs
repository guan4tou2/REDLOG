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
      return times.map(ms => Number(ms.toFixed(2)))
    }, n)
    const heap = async () => {
      await page.requestGC()
      return page.evaluate(() => performance.memory.usedJSHeapSize)
    }
    await sample(4)
    const before = await heap()
    // Keep CI short. For a soak, sample retained heap every 100 cycles
    // instead of relying on one GC at the end of a long run.
    const soak = process.env.PICKER_SOAK === '1'
    const times = []
    const retained = []
    for (let i = 0; i < (soak ? 6 : 1); i++) {
      times.push(...await sample(soak ? 100 : 20))
      retained.push(await heap())
    }
    const after = retained.at(-1)
    const dom = await page.evaluate(() => ({
      elements: document.querySelectorAll('*').length,
      rows: document.querySelectorAll('[role=option]').length
    }))
    // `samples` keeps the order the rounds ran in, so an artefact shows whether
    // slow rounds came together (a runner stall) or throughout.
    return { width, scale, ...dom, heapBytes: after, heapDelta: after - before, retained,
      ...summarize(times), samples: times }
  } finally {
    await page.close()
  }
}

/** Median, p90 and p95 of one measurement's rounds, in ms. */
export function summarize(samples) {
  const times = [...samples].sort((a, b) => a - b)
  const at = q => times[Math.max(0, Math.ceil(times.length * q) - 1)]
  const mid = times.length / 2
  const medianMs = times.length % 2 ? times[Math.floor(mid)] : (times[mid - 1] + times[mid]) / 2
  return { medianMs, p90Ms: at(0.9), p95Ms: at(0.95), times }
}

/**
 * Compare one measurement with the base measured in the same job, same browser.
 *
 * - `fail`: the median is slower (over 2× the base and over it by 1 ms or more),
 *   or the heap, the mounted rows or the elements are over their limits. A real
 *   slowdown moves the median; two stalled rounds do not.
 * - `tail`: only the p90 is over the limit, max(16.7 ms, 1.5× the base p90),
 *   capped at 100 ms. compare.mjs measures once more and judges the second
 *   attempt; a tail over twice in a row fails.
 * - `pass`: otherwise.
 *
 * Tail on the p90, not the p95: over 20 rounds the p95 is the second-worst
 * round, so two scheduler stalls on the runner failed it (#349: p95 22.5 ms
 * from rounds of 22.5 and 23.4 ms, median 3.5 against 2.9). The p90 is the
 * 18th of 20 and needs three slow rounds to move.
 */
export function judgePicker(base, current) {
  const reasons = []
  const medianLimit = Math.max(base.medianMs * 2, base.medianMs + 1)
  const tailLimit = Math.min(100, Math.max(16.7, base.p90Ms * 1.5))
  if (current.medianMs > medianLimit) reasons.push(`median ${current.medianMs} ms > ${medianLimit} ms`)
  if (current.heapDelta > 1024 ** 2) reasons.push(`heap grew ${current.heapDelta} bytes during the rounds`)
  if (current.heapBytes > base.heapBytes + 1024 ** 2) reasons.push(`heap ${current.heapBytes} bytes > base + 1 MiB`)
  if (current.rows > 40) reasons.push(`${current.rows} rows mounted > 40`)
  if (current.elements > 850) reasons.push(`${current.elements} elements > 850`)
  if (reasons.length) return { verdict: 'fail', reasons, medianLimit, tailLimit }
  if (current.p90Ms > tailLimit) return { verdict: 'tail', reasons: [`p90 ${current.p90Ms} ms > ${tailLimit} ms`], medianLimit, tailLimit }
  return { verdict: 'pass', reasons, medianLimit, tailLimit }
}

/** Throws on any measurement whose final verdict is not `pass`. Each entry of
 *  `after` carries its `judgement` (compare.mjs sets it after a retry). */
export function checkPicker(before, after) {
  for (const [index, current] of after.entries()) {
    const judgement = current.judgement ?? judgePicker(before[index], current)
    if (judgement.verdict !== 'pass') {
      throw new Error('Picker performance regression: ' + JSON.stringify({ base: before[index], current, judgement }))
    }
  }
}
