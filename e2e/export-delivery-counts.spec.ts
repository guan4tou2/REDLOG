import { test, expect } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchWithTempHome, openTestProject } from './helpers'

// Spec 077 T025: every number of the export dialog's inclusion section equals
// the completion screen's figures equals the output file's, and one row marked
// 不納入交付 moves all three together. The file is the json's top-level
// `delivery` and the bundle's `manifest.json` `exportPlan.counts`.
//
// Setup follows e2e/export-preview.spec.ts (launch, one project, rows planted
// through the E2E seed door) with the scope the way capture-soak.spec.ts gives
// a project one: `openTestProject`'s `initial` config.
//
// Four kinds of row, so each number has something to count:
//   - a finished command and a lone command end on the scope target  -> in scope
//   - a command on a host outside the scope                          -> out of scope
//   - a command with no host at all                                  -> unanswered

const INSIDE = 'inside.test'
const OUTSIDE = 'outside.test'
const PAIRED = 'echo paired-in-scope'
const LONE = 'echo lone-in-scope'
const FAR = 'echo far-out-of-scope'
const BLANK = 'echo no-host-at-all'

interface Figures { inScope: number; outOfScope: number; unanswered: number; operatorExcluded: number }

test('the dialog, the completion screen and the output file give the same inclusion numbers, and a mark moves all three', async () => {
  test.setTimeout(150_000)
  const { app, page, tmpHome } = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP)
  try {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await openTestProject(page, 'e2e-delivery-counts', { scope: { targets: [INSIDE], excludeTargets: [] } })

    const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf8').trim()}`
    const token = readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf8').trim()
    const now = Date.now()
    const post = async (data: Record<string, unknown>, target?: string): Promise<void> => {
      const response = await fetch(`${base}/api/events/seed`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ agent_type: 'shell', ...(target ? { target_id: target } : {}), data })
      })
      expect(response.ok, `seed ${String(data.command)}`).toBe(true)
    }
    await post({ subtype: 'command_start', command: PAIRED, command_id: 'dc-paired', exit_code: 0, source_timestamp: now - 50_000 }, INSIDE)
    await post({ subtype: 'command_end', command: PAIRED, command_id: 'dc-paired', exit_code: 0, source_timestamp: now - 40_000 }, INSIDE)
    await post({ subtype: 'command_end', command: LONE, command_id: 'dc-lone', exit_code: 0, source_timestamp: now - 30_000 }, INSIDE)
    await post({ subtype: 'command_end', command: FAR, command_id: 'dc-far', exit_code: 0, source_timestamp: now - 20_000 }, OUTSIDE)
    await post({ subtype: 'command_end', command: BLANK, command_id: 'dc-blank', exit_code: 0, source_timestamp: now - 10_000 })
    await expect.poll(() => page.evaluate(async () =>
      (await window.redlog.events.query({ agentType: 'shell', limit: -1 })).length), { timeout: 15_000 }).toBeGreaterThanOrEqual(5)
    // Rows the app derives from these (a scope violation for the outside host)
    // land a moment later; wait until the total stops moving so the second
    // dialog is not resolved against more rows than the first.
    let last = -1
    await expect.poll(async () => {
      const total = await page.evaluate(async () => (await window.redlog.events.query({ limit: -1 })).length)
      const settled = total === last
      last = total
      return settled
    }, { intervals: [1_000], timeout: 20_000 }).toBe(true)

    const dialogNumber = async (key: string): Promise<number> => {
      const cell = page.getByTestId(`export-inclusion-${key}`)
      return (await cell.count()) === 0 ? 0 : Number((await cell.textContent())!.trim())
    }
    const dialogFigures = async (): Promise<Figures> => ({
      inScope: await dialogNumber('inScope'),
      outOfScope: await dialogNumber('outOfScope'),
      unanswered: await dialogNumber('unanswered'),
      operatorExcluded: await dialogNumber('operatorExcluded')
    })
    const rowCount = (): Promise<number> =>
      page.evaluate(async () => (await window.redlog.events.query({ limit: -1 })).length)
    /** Opens the dialog in the given format and returns its inclusion numbers once the plan is shown. */
    const openDialog = async (format: 'json' | 'bundle'): Promise<Figures> => {
      await page.getByRole('button', { name: 'Export', exact: true }).click()
      await expect(page.getByLabel('Export range', { exact: true })).toHaveValue('all')
      if (format === 'json') {
        await page.getByLabel('Export format', { exact: true }).selectOption('other')
        await page.getByLabel('Other formats', { exact: true }).selectOption('json')
      } else {
        await page.getByLabel('Export format', { exact: true }).selectOption('bundle')
      }
      await expect(page.getByTestId('export-inclusion')).toBeVisible()
      await expect(page.getByTestId('export-confirm')).toBeEnabled()
      return dialogFigures()
    }
    /** Confirms, and reads the completion screen's figures and the delivery it points at. */
    const exportAndRead = async (): Promise<{ screen: Figures; artifactPath: string }> => {
      await page.getByTestId('export-confirm').click()
      await expect(page.getByTestId('export-completed')).toBeVisible({ timeout: 60_000 })
      const included = page.getByTestId('export-completed-included')
      const withheld = page.getByTestId('export-completed-withheld')
      const attribute = async (name: string): Promise<number> =>
        (await withheld.count()) === 0 ? 0 : Number(await withheld.getAttribute(name))
      const screen: Figures = {
        // No out-of-scope row is ticked in, so everything delivered is in scope.
        inScope: (await included.count()) === 0 ? 0 : Number((await included.textContent())!.trim()),
        outOfScope: await attribute('data-out-of-scope'),
        unanswered: await attribute('data-unanswered'),
        operatorExcluded: await attribute('data-operator-excluded')
      }
      const artifactPath = await page.evaluate(async () => {
        const result = await window.redlog.data.recentExport()
        if (!result.ok || !result.delivery) throw new Error('completed result missing')
        return result.delivery.artifactPath
      })
      await page.getByRole('button', { name: 'Close', exact: true }).last().click()
      return { screen, artifactPath }
    }
    const jsonFigures = (artifactPath: string): Figures => {
      expect(existsSync(artifactPath), artifactPath).toBe(true)
      const delivery = JSON.parse(readFileSync(artifactPath, 'utf8')).delivery as {
        delivered: number; includedOutOfScope: number
        withheld: { outOfScope: number; unanswered: number; operatorExcluded: number }
      }
      return {
        inScope: delivery.delivered - delivery.includedOutOfScope,
        outOfScope: delivery.withheld.outOfScope,
        unanswered: delivery.withheld.unanswered,
        operatorExcluded: delivery.withheld.operatorExcluded
      }
    }

    // json, before any mark.
    const dialog1 = await openDialog('json')
    const total1 = await rowCount()
    expect(dialog1.inScope, 'rows on the scope target are in scope').toBeGreaterThanOrEqual(3)
    expect(dialog1.outOfScope, 'the row on the other host is out of scope').toBeGreaterThanOrEqual(1)
    expect(dialog1.unanswered, 'the command with no host is pending').toBeGreaterThanOrEqual(1)
    expect(dialog1.operatorExcluded).toBe(0)
    const run1 = await exportAndRead()
    expect(run1.screen, 'completion screen = dialog').toEqual(dialog1)
    expect(jsonFigures(run1.artifactPath), 'file = dialog').toEqual(dialog1)

    // Mark one finished command through the inspector toggle's path.
    const marked = await page.evaluate(async (command) => {
      const rows = await window.redlog.events.query({ agentType: 'shell', limit: -1 })
      const end = rows.find(row => row.data.subtype === 'command_end' && row.data.command === command)
      if (!end) throw new Error(`no command_end row for ${command}`)
      return window.redlog.delivery.setExcluded(end.id, true)
    }, PAIRED)
    expect(marked, 'the mark is written').toBe(true)

    // json, after the mark: the same three places, moved by the same number.
    const dialog2 = await openDialog('json')
    const total2 = await rowCount()
    const excluded = dialog2.operatorExcluded - dialog1.operatorExcluded
    expect(excluded, 'the marked command leaves with both its rows (FR-008)').toBeGreaterThanOrEqual(2)
    // Rows written between the two dialogs: the mark itself, and from D4 on the
    // json export's seal. Each is a `system` row, and a system row is always
    // delivered and in scope (src/core/delivery/state.ts), so it adds to 範圍內
    // while the command's rows leave it.
    const added = total2 - total1
    expect(dialog1.inScope + added - dialog2.inScope, '範圍內 loses what 已排除 gains, after the rows written in between').toBe(excluded)
    expect(dialog2.outOfScope).toBe(dialog1.outOfScope)
    expect(dialog2.unanswered).toBe(dialog1.unanswered)
    const run2 = await exportAndRead()
    expect(run2.screen, 'completion screen = dialog, after the mark').toEqual(dialog2)
    expect(jsonFigures(run2.artifactPath), 'file = dialog, after the mark').toEqual(dialog2)

    // bundle: the dialog's numbers are the manifest's.
    const dialog3 = await openDialog('bundle')
    const total3 = await rowCount()
    expect(dialog3.outOfScope).toBe(dialog2.outOfScope)
    expect(dialog3.unanswered).toBe(dialog2.unanswered)
    expect(dialog3.operatorExcluded).toBe(dialog2.operatorExcluded)
    expect(dialog3.inScope).toBe(dialog2.inScope + (total3 - total2))
    const run3 = await exportAndRead()
    expect(run3.screen, 'completion screen = dialog, bundle').toEqual(dialog3)
    const manifest = JSON.parse(readFileSync(join(run3.artifactPath, 'manifest.json'), 'utf8')) as {
      exportPlan: { counts: Figures }
    }
    const { inScope, outOfScope, unanswered, operatorExcluded } = manifest.exportPlan.counts
    expect({ inScope, outOfScope, unanswered, operatorExcluded }, 'manifest = dialog').toEqual(dialog3)
  } catch (error) {
    console.log(`[DBG] ${(error as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw error
  } finally {
    await app.close()
  }
})
