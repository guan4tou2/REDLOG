import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { launchWithTempHome, openTestProject, openView, setTimelineMode, timelineMode, answerPendingInDialog } from './helpers'

// Spec 077 FR-046: a mark set in the window keeps the event AND the recording
// that holds it out of the evidence bundle. The unit tests cover the plan and
// the bundle writer; this is the one path that runs the whole thing from the
// operator's click to the bytes on disk.
//
// The fixture is planted through the E2E seed door (src/core/api-server.ts:326)
// because a built-in-terminal recording cannot be produced without a real PTY.
// Two terminals, two recordings: A holds the marked command, B is the control
// that must travel.
//
// The marked command is a FINISHED one: a `command_start` and a `command_end`
// with the same `command_id` and the same `command`. A paired command collapses
// into ONE mark whose anchor is the END row
// (src/renderer/src/lib/timelineIntervals.ts:220), and the switch is written on
// that row — but the mark is a statement about the command, so both rows are
// left out of the bundle (src/core/delivery/marks.ts). "The token is in no
// file" therefore also proves the `command_start` — which carries the same
// command text — was left out, which is exactly what an unfinished start could
// not show.

const TOKEN = 'DNE-TOKEN-7f3a'
const CAST_A = 'recording-a.cast'
const CAST_B = 'recording-b.cast'

/** An asciicast v2 file: a JSON header line, then `[time, "o", data]` lines. */
function asciicast(lines: string[]): string {
  return [
    JSON.stringify({ version: 2, width: 80, height: 24, timestamp: 1_700_000_000 }),
    ...lines.map((line, i) => JSON.stringify([0.1 * (i + 1), 'o', `${line}\r\n`]))
  ].join('\n') + '\n'
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

/** Every file under `dir`, recursively, as paths relative to `dir`. */
function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...walk(full).map((p) => join(entry, p)))
    else out.push(entry)
  }
  return out
}

/** The renderer bridge is reached through a cast at each `page.evaluate`: the
 *  global augmentation lives in src/renderer/src/env.d.ts, which a spec does
 *  not load. e2e/helpers.ts and e2e/evidence-views.spec.ts take the same route. */

test.describe.serial('do-not-export mark keeps the event and its recording out of the bundle', () => {
  let app: ElectronApplication
  let page: Page
  let tmpHome: string
  let projectPath = ''

  /** Prints a failing step's first lines before teardown: a bare "Test timeout
   *  exceeded" names nothing (CLAUDE.md). */
  const attempt = async (body: () => Promise<void>): Promise<void> => {
    try {
      await body()
    } catch (error) {
      console.log(`[DBG] ${(error as Error).message.split('\n').slice(0, 6).join(' | ')}`)
      throw error
    }
  }

  test.beforeAll(async () => {
    test.setTimeout(120_000)
    const launched = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP)
    app = launched.app
    page = launched.page
    tmpHome = launched.tmpHome
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await openTestProject(page, 'e2e-dne-export')
    projectPath = await page.evaluate(async () => {
      const bridge = (window as unknown as { redlog: {
        project: { active: () => Promise<{ id: string } | null>; list: () => Promise<Array<{ id: string; path: string }>> }
      } }).redlog
      const active = await bridge.project.active()
      const list = await bridge.project.list()
      return list.find((p) => p.id === active?.id)?.path ?? ''
    })
    expect(projectPath, 'the open project has a directory').toBeTruthy()

    // The recordings themselves. The bundle copies casts/ from disk
    // (src/core/bundle-export.ts:590-594), so the files have to exist for the
    // listing and the copy to have anything to decide about.
    const castA = asciicast([
      'nmap -sV client.example',
      `cat /root/${TOKEN}.txt`,
      `${TOKEN}: leaked in the recording`
    ])
    const castB = asciicast(['id', 'uid=0(root) gid=0(root)'])
    mkdirSync(join(projectPath, 'casts'), { recursive: true })
    writeFileSync(join(projectPath, 'casts', CAST_A), castA)
    writeFileSync(join(projectPath, 'casts', CAST_B), castB)

    const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf8').trim()}`
    const token = readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf8').trim()
    const post = async (agentType: string, data: Record<string, unknown>): Promise<void> => {
      const response = await fetch(`${base}/api/events/seed`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ agent_type: agentType, data })
      })
      expect(response.ok, `seed ${agentType}/${String(data.subtype)}`).toBe(true)
    }

    const now = Date.now()
    // Terminal A: one ordinary paired command, then the command to be marked —
    // also paired, and newest, so it sits at the right edge of the default view.
    const termA = { terminalId: 'dne-term-a', shell: 'zsh', recordingId: 'dne-rec-a' }
    await post('shell', {
      ...termA, subtype: 'session_start', source_timestamp: now - 360_000,
      castPath: `casts/${CAST_A}`, castSha256: sha256(castA), castBytes: Buffer.byteLength(castA)
    })
    await post('shell', {
      ...termA, subtype: 'command_start', command: 'nmap -sV client.example',
      command_id: 'dne-a-nmap', source_timestamp: now - 300_000
    })
    await post('shell', {
      ...termA, subtype: 'command_end', command: 'nmap -sV client.example',
      command_id: 'dne-a-nmap', exit_code: 0, source_timestamp: now - 240_000
    })
    await post('shell', {
      ...termA, subtype: 'command_start', command: `cat /root/${TOKEN}.txt`,
      command_id: 'dne-a-token', source_timestamp: now - 60_000
    })
    await post('shell', {
      ...termA, subtype: 'command_end', command: `cat /root/${TOKEN}.txt`,
      command_id: 'dne-a-token', exit_code: 0, source_timestamp: now - 30_000
    })
    // Terminal B: the control. One paired command, nothing marked.
    const termB = { terminalId: 'dne-term-b', shell: 'bash', recordingId: 'dne-rec-b' }
    await post('shell', {
      ...termB, subtype: 'session_start', source_timestamp: now - 420_000,
      castPath: `casts/${CAST_B}`, castSha256: sha256(castB), castBytes: Buffer.byteLength(castB)
    })
    await post('shell', {
      ...termB, subtype: 'command_start', command: 'id', command_id: 'dne-b-id',
      source_timestamp: now - 200_000
    })
    await post('shell', {
      ...termB, subtype: 'command_end', command: 'id', command_id: 'dne-b-id',
      exit_code: 0, source_timestamp: now - 160_000
    })

    // The rows are written; give the panel its batch before the view mounts.
    await page.waitForTimeout(1200)
  })

  test.afterAll(async () => {
    if (app) await app.close()
  })

  test('the mark is set on the command in the Timeline inspector', async () => {
    test.setTimeout(120_000)
    await attempt(async () => {
      await openView(page, 'timeline')
      await page.getByTestId('timeline-more-menu').waitFor({ state: 'visible', timeout: 10_000 })
      // Command marks are drawn on the terminal rows in the standard reading
      // only (src/renderer/src/components/Timeline.tsx:2937).
      if (await timelineMode(page) !== 'standard') await setTimelineMode(page, 'standard')
      await expect(page.getByTestId('timeline-standard-track')).toBeVisible()

      // The marked command is a paired one, so it is one command mark on its
      // terminal's row
      // (src/renderer/src/components/timeline/TimelineCommandTracks.tsx:156-157),
      // and the switch below is written on its END row
      // (src/renderer/src/lib/timelineIntervals.ts:220).
      const mark = page.locator('[data-timeline-event][aria-label*="DNE-TOKEN-7f3a"]')
      await expect(mark).toHaveCount(1)
      // A single click selects and shows the bottom bar; the body — and with it
      // the inspector's controls — opens on a double click
      // (src/renderer/src/components/Timeline.tsx:1847-1867).
      await mark.click()
      await expect(page.getByTestId('timeline-detail-panel')).toBeVisible()
      await mark.dblclick()
      await expect(page.getByTestId('timeline-detail-body')).toBeVisible()

      const toggle = page.getByRole('button', { name: 'Exclude from export', exact: true })
      await expect(toggle).toHaveAttribute('aria-pressed', 'false')
      await toggle.click()
      // The switch moves only on the written value
      // (src/renderer/src/components/Timeline.tsx:3132-3143).
      const marked = page.getByRole('button', { name: 'Excluded from export', exact: true })
      await expect(marked).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByRole('button', { name: 'Exclude from export', exact: true })).toHaveCount(0)
    })
  })

  test('the preview lists the recording that holds the mark and cannot hand it over', async () => {
    test.setTimeout(120_000)
    await attempt(async () => {
      await page.getByRole('button', { name: 'Export', exact: true }).click()
      await expect(page.getByTestId('export-dialog')).toBeVisible()
      await expect(page.getByLabel('Export range', { exact: true })).toHaveValue('all')
      // Opened from the Timeline the dialog starts on the view's own slice
      // format: Timeline.tsx:1534 contributes `format: 'timeline'` and
      // ExportMenu.tsx openDialog (334-345) adopts it, so choose bundle here.
      await page.getByLabel('Export format', { exact: true }).selectOption('bundle')
      await expect(page.getByLabel('Export format', { exact: true })).toHaveValue('bundle')
      await expect(page.getByTestId('export-preview-subset')).toHaveText('Entire approved snapshot')

      // Both rows of the marked command are withheld, and the inclusion section
      // says so on its Excluded row (en.json "export.inclusion.operatorExcluded").
      await expect(page.getByTestId('export-inclusion')).toContainText(/Excluded\s*[1-9]/)

      // Recording A holds the mark: listed, not selectable, and saying how many
      // events it holds (src/renderer/src/components/ExportMenu.tsx:111-134;
      // src/renderer/src/i18n/en.json:1672).
      const held = page.getByTestId(`export-attachment-casts/${CAST_A}`)
      await expect(held).toHaveAttribute('data-status', 'contains-withheld')
      await expect(held).toContainText('holds 1 event(s) excluded from export')
      const heldBox = page.getByLabel(`casts/${CAST_A}`, { exact: true })
      await expect(heldBox).toBeDisabled()
      await expect(heldBox).not.toBeChecked()

      // Recording B is the control: listed, ticked, and it travels.
      const travels = page.getByTestId(`export-attachment-casts/${CAST_B}`)
      await expect(travels).toHaveAttribute('data-status', 'included')
      const travelsBox = page.getByLabel(`casts/${CAST_B}`, { exact: true })
      await expect(travelsBox).toBeEnabled()
      await expect(travelsBox).toBeChecked()
    })
  })

  test('the bundle carries the control recording and neither the mark nor its recording', async () => {
    test.setTimeout(180_000)
    await attempt(async () => {
      // FR-027: the rows with no target are pending, and the operator answers
      // them 交付 first. The marked command is excluded, not pending, so this
      // does not deliver it.
      await answerPendingInDialog(page)
      await page.getByTestId('export-confirm').click()
      await expect(page.getByTestId('export-completed')).toBeVisible({ timeout: 120_000 })
      const delivery = await page.evaluate(async () => {
        const bridge = (window as unknown as { redlog: {
          data: { recentExport: () => Promise<{ ok: true; delivery: { artifactPath: string } | null } | { ok: false; error: string }> }
        } }).redlog
        const result = await bridge.data.recentExport()
        if (!result.ok || !result.delivery) throw new Error('completed result missing')
        return result.delivery
      })
      const bundle = delivery.artifactPath
      expect(existsSync(join(bundle, 'manifest.json')), 'a bundle is a directory with a manifest').toBe(true)

      // 1. The marked command's text is nowhere in the bundle — not in
      //    events.jsonl, and not in the recording that held it.
      const files = walk(bundle).map((name) => name.split(sep).join('/'))
      expect(files.length).toBeGreaterThan(0)
      const carrying = files.filter((name) => readFileSync(join(bundle, name), 'utf8').includes(TOKEN))
      expect(carrying, `files carrying ${TOKEN}`).toEqual([])

      // 2. The control recording travelled; the marked one did not.
      expect(files).toContain(`casts/${CAST_B}`)
      expect(files).not.toContain(`casts/${CAST_A}`)

      // 3. The manifest declares the omission and its reason, and says nothing
      //    about the recording that travelled
      //    (src/core/bundle-export.ts:86, :874-880).
      const manifest = JSON.parse(readFileSync(join(bundle, 'manifest.json'), 'utf8')) as {
        omittedAttachments?: Array<{ path: string; reason: string }>
        files?: Array<{ path: string }>
      }
      const omitted = manifest.omittedAttachments ?? []
      expect(omitted).toContainEqual({ path: `casts/${CAST_A}`, reason: 'contains-withheld' })
      expect(omitted.filter((entry) => entry.path === `casts/${CAST_B}`)).toEqual([])
      expect((manifest.files ?? []).map((file) => file.path)).toContain(`casts/${CAST_B}`)

      // 4. The delivered rows are the ones the preview promised: the marked
      //    command is absent from events.jsonl, the control is not.
      //    Each row's `data` is a JSON string, not an object
      //    (src/core/bundle-export.ts:383-387), so it is parsed here.
      const delivered = readFileSync(join(bundle, 'events.jsonl'), 'utf8')
        .split('\n').filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as { data?: unknown })
      const commands = delivered.map((row) => {
        const data = (typeof row.data === 'string' ? JSON.parse(row.data) : row.data) as
          | Record<string, unknown>
          | undefined
        return data?.command
      })
      // The control first: it proves the rows are being read at all, so the
      // absence below cannot pass on an empty list.
      expect(commands).toContain('id')
      expect(commands).not.toContain(`cat /root/${TOKEN}.txt`)
    })
  })
})
