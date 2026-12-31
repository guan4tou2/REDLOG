import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import http from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { makeTempHome, openView, expectAppBuild, answerPendingViaBridge } from './helpers'
import { settledCaptionState, expectClearOfCaptionControls } from './caption-geometry'
import { readCastSlice } from '../src/core/cast-slice'
import { operationPairKey } from '../src/core/operation-pair-key'

// Smoke test for a PACKAGED build, run against the executable rather than the
// source tree. Source-only launches cannot see what packaging changes —
// which files land in resources/, whether the native modules
// load, whether the shipped hooks and verifier are the ones the app reaches for.
//
// Skipped unless REDLOG_PACKAGED_APP points at the executable, so CI (which does
// not build one) is unaffected:
//
//   npx electron-builder --win dir --x64 --publish never --config.npmRebuild=false
//   REDLOG_PACKAGED_APP=<...>/dist/win-unpacked/RedLog.exe \
//     npx playwright test e2e/packaged-smoke.spec.ts
//
// Optional: REDLOG_PACKAGED_WSL_DISTRO=<name> also drives the bash hook inside
// that WSL distribution against the same isolated profile.
//
// The profile is isolated (HOME/USERPROFILE and --user-data-dir are a temp dir),
// so nothing here touches the operator's own RedLog or PowerShell profile.
// What this does NOT exercise: the NSIS installer, shortcuts and the uninstaller —
// it runs whatever executable it is given. .github/workflows/windows-install-smoke.yml
// installs the NSIS build on a clean runner, points this spec at the installed
// exe, then uninstalls and checks what is left.
// FirstRun, enrollment, I/O, filtered-export and rotation journeys also honor
// REDLOG_PACKAGED_APP so their UI checks can exercise the installed build.

const exe = process.env.REDLOG_PACKAGED_APP
const wslDistro = process.env.REDLOG_PACKAGED_WSL_DISTRO

interface Ev { engagementId?: string; sessionId?: string; agentType: string; data: Record<string, unknown> }

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    executablePath: exe!,
    args: [`--user-data-dir=${join(home, 'userdata')}`],
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      // Carry the isolated profile into a WSL distro, and back out to the
      // Windows processes it starts (cmd.exe), so WSL resolves THIS profile.
      WSLENV: `${process.env.WSLENV ? process.env.WSLENV + ':' : ''}USERPROFILE/p`,
      REDLOG_E2E: '1',
      // #275: it types into a focused terminal, which needs real OS focus.
      REDLOG_E2E_SHOW: '1',
      NODE_ENV: 'test'
    }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

const events = (page: Page): Promise<Ev[]> =>
  page.evaluate(async () => (await window.redlog.events.query({ limit: 1000 })) as unknown as Ev[])

const shellEnd = (list: Ev[], command: string): Ev | undefined =>
  list.find((e) => e.agentType === 'shell' && e.data.subtype === 'command_end' && e.data.command === command)

const shellStart = (list: Ev[], command: string): Ev | undefined =>
  list.find((e) => e.agentType === 'shell' && e.data.subtype === 'command_start' && e.data.command === command)

const toWsl = (p: string): string =>
  p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_m, d: string) => `/mnt/${d.toLowerCase()}`)

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const c = spawn(cmd, args, { env })
    let out = ''
    c.stdout.on('data', (d) => (out += d))
    c.stderr.on('data', (d) => (out += d))
    c.on('close', (code) => resolve({ code, out }))
  })
}

test.describe('packaged app', () => {
  test.skip(!exe, 'set REDLOG_PACKAGED_APP to a packaged executable to run this')

  test('records, exports, verifies and survives a restart', async () => {
    test.setTimeout(300_000)
    const home = makeTempHome('redlog-pkg-')
    const rl = join(home, '.redlog')
    let { app, page } = await launch(home)
    try {
      await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
      await page.reload()
      await page.waitForSelector('[data-testid="project-picker"]', { timeout: 30_000 })

      await test.step('the API is up before any project is open', async () => {
        const port = readFileSync(join(rl, 'api-port'), 'utf8').trim()
        const token = readFileSync(join(rl, 'api-token'), 'utf8').trim()
        const res = await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { Authorization: `Bearer ${token}` } })
        expect(res.status).toBe(200)
        expect(await res.json()).toMatchObject({ ok: true, projectOpen: false })
      })

      await test.step('create a project', async () => {
        await page.getByRole('button', { name: 'Create new project' }).click()
        await page.getByPlaceholder('e.g. Client-Pentest-Q3').fill('pkg-smoke')
        await page.getByRole('button', { name: 'Create project', exact: true }).click()
        await page.waitForSelector('[data-testid="view-root"]', { timeout: 30_000 })
        await expectAppBuild(app,page,process.env.REDLOG_EXPECTED_BUILD)
        if (process.env.REDLOG_EXPECTED_BUILD) await openView(page,'dashboard')
        // UI v2 §11: the setup cards the steps below use are on the Feed.
        await openView(page, 'search')
        await expect(page.getByTestId('day0-feed')).toBeVisible({ timeout: 30_000 })
        // An installed RedLog may already own its default port. This isolated
        // smoke must not stop the operator's proxy or depend on that port being
        // free. Use the real settings bridge to restart only this candidate.
        const reservation = http.createServer()
        await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve))
        const isolatedProxyPort = (reservation.address() as { port: number }).port
        await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()))
        await page.evaluate(async port => {
          const cfg = await window.redlog.config.get()
          await window.redlog.config.save({ ...cfg, httpCapture: { ...(cfg.httpCapture as object), port } })
          await window.redlog.httpCapture.stop()
          const status = await window.redlog.httpCapture.start()
          if (status.state !== 'running') throw new Error(status.error ?? 'Isolated HTTP capture did not start')
        }, isolatedProxyPort)
      })

      // BEFORE the terminal step on purpose: that step failed three times on a
      // terminal that was outside the viewport (see the step itself), and this
      // result must not depend on it. The OS draws its window buttons over the
      // top-right of the page on Windows, where the overlay is certain, so
      // there a missing overlay is a failure, not a skip.
      if (process.platform !== 'darwin') {
        await test.step('nothing the page draws sits under the OS window buttons', async () => {
          const state = await settledCaptionState(page)
          if (!state.visible && process.platform !== 'win32') {
            test.info().annotations.push({ type: 'not-exercised', description: `window controls overlay not visible on ${process.platform} (${state.note})` })
            return
          }
          await expectClearOfCaptionControls(page, 'packaged app, project open')
          await page.getByTestId('titlebar-export').click()
          await expect(page.getByTestId('export-dialog')).toBeVisible()
          await expectClearOfCaptionControls(page, 'packaged app, export dialog open')
          await page.keyboard.press('Escape')
          await expect(page.getByTestId('export-dialog')).toHaveCount(0)
        })
      }

      await test.step('the built-in terminal records a command with its exit code and a cast', async () => {
        // Wait for the shell's own prompt: keys typed before it starts are lost.
        // The first run keeps the built-in terminal behind a toggle; a project
        // past it shows the terminal directly. Wait for whichever is there:
        // counting the toggle before it has rendered skips the click.
        const toggle = page.getByTestId('first-run-builtin-toggle')
        await expect(toggle.or(page.locator('.xterm').first())).toBeVisible({ timeout: 30_000 })
        if (await toggle.count() && (await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
        // xterm draws no row while its screen is outside the viewport, so a
        // terminal below the fold reads as blank whatever its shell has
        // printed (test/terminal-offscreen-blank.test.tsx). The Windows
        // runner's window is 1024x720: the first-run terminal sits at the
        // fold, and the HTTP card above it grows when the proxy's status
        // arrives. So it is brought into view on every look, not once.
        const terminal = page.locator('.xterm').first()
        await expect(async () => {
          await terminal.scrollIntoViewIfNeeded({ timeout: 5_000 })
          await expect(terminal).toContainText(/PS .*>|[$#%]\s+$/, { timeout: 2_000 })
        }).toPass({ timeout: 30_000 })
        await terminal.click()
        await page.keyboard.type('echo redlog-ok-builtin')
        await page.keyboard.press('Enter')
        await expect.poll(async () => shellEnd(await events(page), 'echo redlog-ok-builtin'), { timeout: 30_000 }).toBeTruthy()
        const end = shellEnd(await events(page), 'echo redlog-ok-builtin')!
        expect(end.data.source).toBe('builtin-terminal')
        expect(end.data.exit_code).toBe(0)
        const cast = (end.data.io as { ref?: string } | undefined)?.ref
        expect(cast, 'command_end should point at its recording').toBeTruthy()
        expect(existsSync(cast!)).toBe(true)
        await expect.poll(async () => (await readCastSlice(cast!, 0, Number.MAX_SAFE_INTEGER))?.text)
          .toMatch(/(?:^|[\r\n])redlog-ok-builtin[ \t]*(?:[\r\n]|$)/)
      })

      if (process.platform === 'win32') {
        await test.step('the PowerShell hook installs once, records real exit codes, and uninstalls clean', async () => {
          const install = async (): Promise<void> => {
            const r = await page.evaluate(async () => window.redlog.hooks.install('shell-powershell'))
            expect((r as { success: boolean }).success).toBe(true)
          }
          await install()
          await install()
          const profiles = ['PowerShell', 'WindowsPowerShell'].map((d) => join(home, 'Documents', d, 'Microsoft.PowerShell_profile.ps1'))
          for (const p of profiles.filter(existsSync)) {
            const lines = readFileSync(p, 'utf8').split(/\r?\n/).filter((l) => /shell-hook\.ps1/.test(l))
            expect(lines, `${p}: installing twice must leave one source line`).toHaveLength(1)
          }

          // Drive a real interactive Windows PowerShell with the hook the app installed.
          const hook = join(rl, 'shell-hook.ps1')
          expect(existsSync(hook)).toBe(true)
          const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NoExit', '-Command', `. '${hook}'`], {
            env: { ...process.env, USERPROFILE: home, HOME: home },
            stdio: ['pipe', 'pipe', 'pipe']
          })
          child.stdout.on('data', () => undefined)
          child.stderr.on('data', () => undefined)
          const closed = new Promise<void>((r) => child.on('close', () => r()))
          for (const c of ['echo pkg-win-canary', 'cmd /c exit 3', 'exit']) {
            child.stdin.write(`${c}\r\n`)
            await new Promise((r) => setTimeout(r, 2000))
          }
          child.stdin.end()
          await closed

          await expect.poll(async () => shellEnd(await events(page), 'cmd /c exit 3'), { timeout: 20_000 }).toBeTruthy()
          const list = await events(page)
          expect(shellEnd(list, 'echo pkg-win-canary')?.data.exit_code).toBe(0)
          // A failing command must not be recorded as success. The shipped hook
          // once read $LASTEXITCODE before $? and recorded 0 for everything.
          expect(shellEnd(list, 'cmd /c exit 3')?.data.exit_code).toBe(3)
          // Each command is one operation. The hook once sent neither a source
          // session nor a command id, so start and end could not pair and
          // Activity listed every PowerShell command twice (2026-10-28).
          for (const command of ['echo pkg-win-canary', 'cmd /c exit 3']) {
            const key = operationPairKey(shellStart(list, command) ?? { agentType: 'shell' })
            expect(key, `${command}: command_start carries a pair key`).not.toBeNull()
            expect(operationPairKey(shellEnd(list, command)!), `${command}: start and end pair`).toBe(key)
          }
          expect(operationPairKey(shellEnd(list, 'echo pkg-win-canary')!)).not.toBe(operationPairKey(shellEnd(list, 'cmd /c exit 3')!))

          const un = await page.evaluate(async () => window.redlog.hooks.uninstall('shell-powershell'))
          expect((un as { success: boolean }).success).toBe(true)
          for (const p of profiles.filter(existsSync)) {
            expect(readFileSync(p, 'utf8')).not.toMatch(/shell-hook\.ps1/)
          }
        })
      }

      if (process.platform === 'win32' && wslDistro) {
        await test.step(`the bash hook inside WSL (${wslDistro}) reaches this profile`, async () => {
          const hook = join(dirname(exe!), 'resources', 'hooks', 'shell-bash-hook.sh')
          expect(existsSync(hook), 'the packaged hook').toBe(true)
          const script = join(home, 'wsl-hook-run.sh')
          // A scratch HOME so the distro's own ~/.redlog (which the hook prefers
          // when it exists) cannot shadow the Windows profile; the first lookup
          // runs cmd.exe, which would swallow a piped script, so do it with
          // stdin closed. Refuses to send anything unless WSL sees THIS profile.
          writeFileSync(script, [
            '#!/usr/bin/env bash',
            'hook="$1"; expected="$2"',
            `seen=$(cmd.exe /c 'echo %USERPROFILE%' 2>/dev/null | tr -d '\\r'); seen=$(wslpath "$seen" 2>/dev/null)`,
            '[ "$seen" = "$expected" ] || { echo "ABORT: WSL sees $seen, expected $expected"; exit 9; }',
            'export HOME=$(mktemp -d); rc="$HOME/rc"',
            'printf \'source "%s"\\n_redlog_is_running </dev/null\\n\' "$hook" > "$rc"',
            "printf 'echo wsl-canary\\nls /nonexistent-path-zz\\nexit\\n' | bash --rcfile \"$rc\" -i >/dev/null 2>&1",
            'rm -rf "$HOME"',
            ''
          ].join('\n'), { mode: 0o755 })
          const r = await run('wsl.exe', ['-d', wslDistro, '--', 'bash', toWsl(script), toWsl(hook), toWsl(home)], {
            ...process.env, USERPROFILE: home, HOME: home,
            WSLENV: `${process.env.WSLENV ? process.env.WSLENV + ':' : ''}USERPROFILE/p`
          })
          expect(r.code, r.out).toBe(0)
          await expect.poll(async () => shellEnd(await events(page), 'ls /nonexistent-path-zz'), { timeout: 20_000 }).toBeTruthy()
          const list = await events(page)
          expect(shellEnd(list, 'echo wsl-canary')?.data.exit_code).toBe(0)
          expect(shellEnd(list, 'ls /nonexistent-path-zz')?.data.exit_code).toBe(2)
        })
      }

      // Exercise real mitmdump BEFORE export. The loopback flows are answered
      // 不交付 at export, which must produce a verifiable projection (#329), not
      // a false full chain.
      const hasMitmdump = spawnSync('mitmdump', ['--version'], { stdio: 'ignore' }).status === 0
      if (!hasMitmdump) {
        test.info().annotations.push({ type: 'not-exercised', description: 'mitmdump is absent; HTTP/HTTPS capture was not exercised' })
      } else {
        await test.step('the managed proxy records a real flow and verifies HTTP/HTTPS without system trust changes', async () => {
          // A failed start carries its reason in `error`, which toMatchObject's
          // diff leaves out because it is not an expected key. Kali's mitmproxy
          // 12 failed this way once on v0.18.5 and passed three times after,
          // with nothing left to say why.
          await expect.poll(() => page.evaluate(() => window.redlog.httpCapture.status()), { timeout: 45_000 })
            .toMatchObject({ state: 'running', certReady: true })
            .catch(async (e) => {
              console.log(`[DBG] proxy status ${JSON.stringify(await page.evaluate(() => window.redlog.httpCapture.status()))}`)
              throw e
            })
          const status = await page.evaluate(() => window.redlog.httpCapture.status())
          const proxy = new URL(status.url!)
          const server = http.createServer((_req, res) => {
            res.setHeader('content-type', 'text/plain')
            res.end('pkg-http-canary-body')
          })
          await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
          const target = `http://127.0.0.1:${(server.address() as { port: number }).port}/pkg-canary?x=1`
          try {
            const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
              const req = http.request({ hostname: proxy.hostname, port: proxy.port, path: target, headers: { Host: new URL(target).host } }, res => {
                let body = ''
                res.on('data', chunk => { body += chunk })
                res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
              })
              req.setTimeout(15_000, () => req.destroy(new Error('proxy request timed out')))
              req.on('error', reject)
              req.end()
            })
            expect(response).toEqual({ status: 200, body: 'pkg-http-canary-body' })
            await expect.poll(async () => (await events(page)).some(e => e.data.subtype === 'http_response' && e.data.url === target), { timeout: 20_000 }).toBe(true)
            const flow = (await events(page)).filter(e => e.data.url === target)
            expect(flow.map(e => e.data.subtype)).toEqual(expect.arrayContaining(['http_request_start', 'http_response']))
            expect(new Set(flow.map(e => e.data.flow_id)).size).toBe(1)
          } finally {
            await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()))
          }

          const card = page.getByTestId('first-run-http')
          // Wait for the card's running state, which mounts its verification listener.
          await expect(page.getByTestId('first-run-http-checks')).toBeVisible({ timeout: 15_000 })
          await expect(card).toHaveAttribute('data-nonce', /^rv-/)
          const nonce = (await card.getAttribute('data-nonce'))!
          expect(status.caPath).toBeTruthy()
          expect(existsSync(status.caPath!)).toBe(true)
          for (const scheme of ['http', 'https']) {
            const result = await run(process.platform === 'win32' ? 'curl.exe' : 'curl', [
              '-sS', '--proxy', status.url!, '--noproxy', '', '--max-time', '15',
              ...(scheme === 'https' ? ['--cacert', status.caPath!, ...(process.platform === 'win32' ? ['--ssl-no-revoke'] : [])] : []),
              '-o', process.platform === 'win32' ? 'NUL' : '/dev/null', '-w', '%{http_code}',
              `${scheme}://redlog.verify.invalid/${nonce}`
            ], { ...process.env, HOME: home, USERPROFILE: home })
            expect(result.code, result.out).toBe(0)
            expect(result.out).toBe('200')
            // Until HTTPS is seen the one client row says "not verified" and the header badge is not drawn.
            if (scheme === 'https') await expect(page.getByTestId('day0-browser')).toHaveAttribute('data-state', 'verified', { timeout: 20_000 })
            else {
              await expect(page.getByTestId('first-run-http-check-https')).toContainText('○ Not verified', { timeout: 20_000 })
              await expect(page.getByTestId('first-run-http-status')).toHaveCount(0)
            }
          }
        })
      }

      await test.step('a command after loopback keeps eligible evidence on both sides of the omission', async () => {
        await (await app.browserWindow(page)).evaluate(window => window.focus())
        await page.locator('.xterm-helper-textarea').first().focus()
        await page.keyboard.type('echo after-loopback')
        await page.keyboard.press('Enter')
        await expect.poll(async () => shellEnd(await events(page), 'echo after-loopback'), { timeout: 30_000 }).toBeTruthy()
        expect(shellEnd(await events(page), 'echo after-loopback')?.data.exit_code).toBe(0)
      })

      // A chained row the operator excludes leaves as a stub in events.jsonl,
      // on every platform. The loopback flows above are logged-tier rows: they
      // are withheld from events_logged.jsonl and leave no stub in the chain,
      // so the view's withheld count (B2c) needs a row of its own.
      let excludedId = ''
      await test.step('a marker the operator excludes before the export', async () => {
        const marker = await page.evaluate(async () => window.redlog.marker.create({ title: 'smoke-excluded-marker' })) as { id?: string } | null
        expect(marker?.id, 'the marker is written').toBeTruthy()
        excludedId = marker!.id!
        expect(await page.evaluate(async (id) => window.redlog.delivery.setExcluded(id, true), excludedId)).toBe(true)
      })

      let bundleDir = ''
      await test.step('an evidence bundle exports and its bundled verifier passes', async () => {
        // FR-027: the canary `echo` has no target, so it is pending until answered.
        // The loopback flows are the group answered 不交付: they stand in for the
        // policy that omitted them before the switch, so an omission still has to
        // give a verifiable projection. `hostGroupOf('127.0.0.1')` is this key.
        const loopbackGroup = 'host:127.0.0.0/24'
        const answered = await answerPendingViaBridge(page, { format: 'bundle', subset: { kind: 'all' } },
          { withhold: [loopbackGroup] })
        if (hasMitmdump) {
          expect(answered.withheld, 'the loopback flows answered 不交付 stand in for the policy that omitted them before the switch').toContain(loopbackGroup)
        }
        const plan = await page.evaluate(async () => window.redlog.data.resolveExportPlan({ format: 'bundle', subset: { kind: 'all' } })) as { ok: boolean; plan?: { id: string } }
        expect(plan.ok).toBe(true)
        const done = await page.evaluate(async (id) => window.redlog.data.executeExportPlan({ planId: id }), plan.plan!.id) as { ok: boolean; artifactPath?: string; error?: string }
        // The failure code is the evidence. A bare `expected true` names nothing,
        // and one export in fourteen failed with no way to say why (#344).
        expect(done.ok, `export failed: ${JSON.stringify(done)}`).toBe(true)
        const dir = done.artifactPath!
        bundleDir = dir
        expect(readdirSync(dir)).toEqual(expect.arrayContaining(['manifest.json', 'events.jsonl', 'redlog-verify.py', 'verify.cmd', 'verify.sh']))

        // The verifier is Python. A machine without it cannot verify, which is
        // worth knowing but is not this build's fault.
        const py = ['python3', 'python'].find((p) => spawnSync(p, ['--version'], { stdio: 'ignore' }).status === 0)
        if (!py) {
          test.info().annotations.push({ type: 'not-exercised', description: 'no python on PATH — the bundled verifier was not run' })
          return
        }
        const v = spawnSync(py, [join(dir, 'redlog-verify.py'), dir], { encoding: 'utf8' })
        expect(v.status, v.stdout + v.stderr).toBe(0)
        const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
        // A v5 bundle keeps every chain position; a withheld row is a stub
        // with no `data` (Spec 077 FR-042).
        expect(manifest).toMatchObject({ bundleVersion: 5, evidence: { kind: 'complete-chain' } })
        const delivered = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
          .filter(row => !('withheld' in row)).map(row => ({ ...row, data: JSON.parse(row.data) }))
        const command = delivered.find(e => e.agent_type === 'shell' && e.data.subtype === 'command_end' && e.data.command === 'echo redlog-ok-builtin')
        expect(command, 'the exported package must carry the recorded canary').toBeTruthy()
        expect(command.data.exit_code).toBe(0)
        expect(delivered.some(e => e.agent_type === 'shell' && e.data.subtype === 'command_end' && e.data.command === 'echo after-loopback' && e.data.exit_code === 0)).toBe(true)
        // Built-in PowerShell owns a cast, not an auto-relay stdout field.
        // Check the delivered recording on every platform, including the
        // printed line (the typed command alone is not proof of output).
        expect(command.data.io?.ref).toBeTruthy()
        const castId = `casts/${basename(String(command.data.io.ref))}`
        expect(manifest.files.some((file: { path: string }) => file.path === castId)).toBe(true)
        expect(existsSync(join(dir, castId))).toBe(true)
        const recorded = await readCastSlice(join(dir, castId), 0, Number.MAX_SAFE_INTEGER)
        // Zsh's prompt redraw leaves a CR and padding after the output; ConPTY
        // uses CRLF. Neither is the command echo, which starts with `echo`.
        expect(recorded?.text).toMatch(/(?:^|[\r\n])redlog-ok-builtin[ \t]*(?:[\r\n]|$)/)
        // The excluded marker is a stub (and the loopback rows, when the proxy
        // ran, are withheld from the logged tier), so the bundle says it is a
        // filtered delivery (FR-114); the links of every position still hold.
        expect(v.stdout).toMatch(/Chain\s*:\s*INTACT/)
        const stubs = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => 'withheld' in row)
        expect(stubs.map(row => row.id), 'the excluded marker leaves as a stub').toContain(excludedId)
        expect(manifest.evidence.selection).toBe('filtered')
        expect(v.stdout).toMatch(/filtered delivery, not the complete original chain/)
      })

      // C3.2(a): the import runs in a separate process (an Electron utility
      // process) that loads the packaged better-sqlite3. Only an installed
      // build shows the entry and the native module load there.
      await test.step('the exported bundle imports as a read-only view', async () => {
        await app.evaluate(({ dialog }, d) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d as string] }) }, bundleDir)
        const r = await page.evaluate(async () => window.redlog.bundleView.pickAndImport()) as { ok: boolean; id?: string; category?: string }
        expect(r.ok, `import failed: ${JSON.stringify(r)}`).toBe(true)
        expect(['verified', 'notAuthenticated', 'keyChangeUnendorsed']).toContain(r.category)
        // Under REDLOG_E2E the app moves userData into HOME (src/main/index.ts):
        // ask it where it is rather than assume --user-data-dir.
        const views = join(await app.evaluate(({ app }) => app.getPath('userData')), 'views')
        expect(readdirSync(views)).toEqual([r.id])
        expect(existsSync(join(views, r.id!, 'view-complete.json'))).toBe(true)
      })

      // C3.2(a) PR B2a: open the view, check what runs while it is open, and
      // close it. The renderer has no path to these channels until the view
      // screens land (PR B2c), so the step calls the gated handlers in main.
      await test.step('the view opens read-only: the API serves no project, the hooks find no identity, writes are refused', async () => {
        const id = readdirSync(join(await app.evaluate(({ app }) => app.getPath('userData')), 'views'))[0]
        const call = (channel: string, ...args: unknown[]): Promise<unknown> => app.evaluate(async ({ ipcMain }, { channel, args }) => {
          const handler = (ipcMain as unknown as { _invokeHandlers: Map<string, (e: unknown, ...a: unknown[]) => unknown> })._invokeHandlers.get(channel)
          return handler ? await handler({ sender: null }, ...args) : 'no handler'
        }, { channel, args })
        expect(await call('bundleView:open', id)).toEqual({ ok: true, id })
        const port = readFileSync(join(rl, 'api-port'), 'utf8').trim()
        const token = readFileSync(join(rl, 'api-token'), 'utf8').trim()
        const health = await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { Authorization: `Bearer ${token}` } })
        expect(await health.json()).toMatchObject({ ok: true, projectOpen: false })
        const read = await fetch(`http://127.0.0.1:${port}/api/events`, { headers: { Authorization: `Bearer ${token}` } })
        expect(read.status).toBe(503)
        expect(existsSync(join(rl, 'active-identity.json'))).toBe(false)
        expect(await call('config:save', {})).toEqual({ ok: false, error: 'view-read-only' })
        expect(await call('overlay:isVisible')).toBe(false)
        expect(await call('bundleView:open', id)).toEqual({ ok: false, error: 'view-read-only' })
        expect(await call('bundleView:close')).toEqual({ ok: true })
        expect(await call('bundleView:close')).toEqual({ ok: false })
      })

      // C3.2(a) PR B2c: the same import through the screens. Nothing is open
      // now (the view above closed), so the picker shows after a reload. The
      // native folder dialog stays stubbed to the exported bundle.
      await test.step('the picker imports a bundle and opens it read-only: banner, Targets notice, close', async () => {
        await page.reload()
        await page.waitForLoadState('domcontentloaded')
        await page.waitForSelector('[data-testid="project-picker"]', { timeout: 30_000 })
        await page.getByTestId('project-import-bundle').click()
        await expect(page.getByTestId('import-bundle-notice')).toContainText('Recording stops while you view this bundle.')
        await page.getByTestId('import-bundle-pick').click()
        const banner = page.getByTestId('bundle-view-banner')
        await expect(banner).toBeVisible({ timeout: 60_000 })
        expect(['verified', 'notAuthenticated', 'keyChangeUnendorsed']).toContain(await banner.getAttribute('data-category'))
        await expect(page.getByTestId('bundle-view-meta')).toContainText('Verified at import')
        // The excluded marker is a stub in the chain (above); the banner counts the chain's stubs.
        await expect(page.getByTestId('bundle-view-withheld')).toContainText(/Rows withheld by the exporter: [1-9]/)
        // Logged rows withheld (the loopback flows, when the proxy ran) leave no
        // stub; the banner counts them as the manifest declares them.
        const loggedWithheld = Object.values(JSON.parse(readFileSync(join(bundleDir, 'manifest.json'), 'utf8')).withheld.logged as Record<string, number>).reduce((n, x) => n + x, 0)
        if (loggedWithheld > 0) await expect(page.getByTestId('bundle-view-withheld-logged')).toHaveText(`Logged rows withheld by the exporter, not in this bundle: ${loggedWithheld}`)
        else await expect(page.getByTestId('bundle-view-withheld-logged')).toHaveCount(0)
        await expect(page.locator('[data-view-btn="timeline"]')).toHaveAttribute('aria-current', 'page')
        await page.locator('[data-view-btn="targets"]').click()
        await expect(page.getByTestId('targets-not-in-view')).toBeVisible()
        await banner.screenshot({ path: test.info().outputPath('bundle-view-banner.png') })
        await page.getByTestId('bundle-view-close').click()
        await page.waitForSelector('[data-testid="project-picker"]', { timeout: 30_000 })
        expect(await page.evaluate(async () => window.redlog.project.active())).toBeNull()
      })

      // C3.2(a) PR B2d-2: re-export from the open view's banner into a folder
      // outside RedLog's data. A bundle with redacted rows cannot be
      // re-exported yet, and the dialog says so before any folder is picked.
      await test.step('a view re-exports from its banner, and the re-export verifies', async () => {
        const out = mkdtempSync(join(tmpdir(), 'redlog-reexport-'))
        try {
          await page.getByTestId('bundle-view-open').first().click()
          await expect(page.getByTestId('bundle-view-banner')).toBeVisible({ timeout: 60_000 })
          await page.getByTestId('bundle-view-reexport').click()
          const dialog = page.getByTestId('reexport-dialog')
          await expect(dialog.getByTestId('reexport-attachments')).toBeVisible({ timeout: 30_000 })
          await expect(dialog.getByTestId('reexport-logged')).toBeVisible()
          await expect(dialog.getByTestId('reexport-mask-source')).toBeVisible()
          const blocked = dialog.getByTestId('reexport-blocked')
          if (await blocked.count() > 0) {
            await expect(blocked).toContainText('contains redacted rows')
            await expect(dialog.getByTestId('reexport-start')).toBeDisabled()
            test.info().annotations.push({ type: 'not-exercised', description: 'the bundle has redacted rows: the re-export itself was not run' })
          } else {
            await app.evaluate(({ dialog }, d) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d as string] }) }, out)
            // A signed smoke bundle and no key on this runner: unsigned needs the tick.
            const anyway = dialog.getByTestId('reexport-unsigned-anyway')
            if (await anyway.count() > 0) {
              await expect(dialog.getByTestId('reexport-start')).toBeDisabled()
              await anyway.check()
            }
            await dialog.getByTestId('reexport-start').click()
            await expect(dialog.getByTestId('reexport-result')).toHaveAttribute('data-state', 'done', { timeout: 120_000 })
            const made = readdirSync(out).filter((n) => n.startsWith('bundle-reexport-'))
            expect(made).toHaveLength(1)
            const py = ['python3', 'python'].find((p) => spawnSync(p, ['--version'], { stdio: 'ignore' }).status === 0)
            if (py) {
              const v = spawnSync(py, [join(out, made[0], 'redlog-verify.py'), join(out, made[0])], { encoding: 'utf8' })
              expect(v.status, v.stdout + v.stderr).toBe(0)
            }
          }
          await dialog.getByTestId('reexport-close').click()
          await page.getByTestId('bundle-view-close').click()
          await page.waitForSelector('[data-testid="project-picker"]', { timeout: 30_000 })
        } finally { rmSync(out, { recursive: true, force: true }) }
      })

      // C3.2(a) PR B2e: both imports above are listed on the picker. One opens
      // from the list; then each is deleted after the confirmation, and only
      // its own folder under views/ goes.
      await test.step('the picker lists the bundle views: one opens from the list, then both are deleted', async () => {
        const views = join(await app.evaluate(({ app }) => app.getPath('userData')), 'views')
        const rows = page.getByTestId('bundle-view-row')
        await expect(rows).toHaveCount(2, { timeout: 30_000 })
        await page.getByTestId('bundle-view-open').first().click()
        await expect(page.getByTestId('bundle-view-banner')).toBeVisible({ timeout: 60_000 })
        await page.getByTestId('bundle-view-close').click()
        await page.waitForSelector('[data-testid="project-picker"]', { timeout: 30_000 })
        await expect(rows).toHaveCount(2, { timeout: 30_000 })
        for (const left of [1, 0]) {
          const id = await rows.first().getAttribute('data-view-id')
          await page.getByTestId('bundle-view-delete').first().click()
          await page.getByTestId('confirm-content').getByRole('checkbox').check()
          await page.getByTestId('confirm-actions').getByRole('button').last().click()
          await expect(rows).toHaveCount(left, { timeout: 30_000 })
          expect(readdirSync(views)).not.toContain(id)
        }
        await expect(page.getByTestId('bundle-views-status')).toHaveAttribute('data-state', 'empty')
        expect(readdirSync(views)).toEqual([])
      })

      await app.close()

      await test.step('after a restart the project, events and recording are still there and searchable', async () => {
        ;({ app, page } = await launch(home))
        // A window that has not produced an animation frame never lets Playwright's
        // click settle as "stable"; one reload gets it painting (as in
        // profile-import.spec.ts).
        // PR #330: make the fresh packaged window paint before stability checks.
        await page.reload()
        await page.waitForLoadState('domcontentloaded')
        await page.waitForSelector('[data-testid="project-picker"], [data-testid="view-root"]', { timeout: 30_000 })
        if (await page.getByTestId('project-picker').count()) {
          // One click on a row opens it.
          await page.getByText('pkg-smoke').first().click()
          await page.waitForSelector('[data-testid="view-root"]', { timeout: 30_000 })
        }
        await expect.poll(async () => shellEnd(await events(page), 'echo redlog-ok-builtin'), { timeout: 20_000 }).toBeTruthy()
        // A live recording is not indexed until it closes; the backfill on
        // project open picks it up.
        await expect.poll(async () => (await page.evaluate(async () => window.redlog.events.castIndexStatus())).pending, { timeout: 30_000 }).toBe(0)
        const hits = await page.evaluate(async () => window.redlog.events.searchCasts('redlog-ok-builtin', 10))
        expect(hits.length).toBeGreaterThan(0)
        const setup = page.getByTestId('capture-open-setup')
        await page.locator('section').filter({ has: setup }).first().screenshot({ path: test.info().outputPath('capture-setup-entry.png') })
        await setup.click()
        // Daily capture repair opens terminal settings, not the first-run guide.
        await expect(page.getByTestId('settings-content')).toHaveAttribute('data-page', 'hooks')
        expect(shellEnd(await events(page), 'echo redlog-ok-builtin')).toBeTruthy()
      })

      await test.step('opening the view left a capture gap in the project that was open', async () => {
        const gaps = (await events(page)).filter((e) => e.agentType === 'system' && e.data.subtype === 'capture_gap' && e.data.reason === 'bundle-view')
        expect(gaps.length).toBe(1)
        expect(gaps[0].data).toMatchObject({ gap_contract: 1, source: 'app', intentional: true })
      })
    } catch (error) {
      console.error('Packaged smoke failed:', error)
      console.error('Terminal failure state:', {
        home,
        panes: await page.evaluate(() => window.redlog.terminal.list()).catch(() => []),
        screen: await page.locator('.xterm').first().innerText().catch(() => ''),
        // Where the terminal sits against the page it scrolls in. All in the
        // window's pixels (getBoundingClientRect and innerHeight).
        view: await page.evaluate(() => {
          const edges = (selector: string): { top: number; bottom: number } | null => {
            const r = document.querySelector(selector)?.getBoundingClientRect()
            return r ? { top: Math.round(r.top), bottom: Math.round(r.bottom) } : null
          }
          return {
            innerHeight, visibility: document.visibilityState,
            page: edges('[data-testid="view-root"]'), terminal: edges('.xterm-screen'), http: edges('[data-testid="first-run-http"]')
          }
        }).catch(() => null),
        commands: (await events(page).catch(() => [])).filter(e => e.agentType === 'shell')
      })
      await page.screenshot({ path: test.info().outputPath('packaged-failure.png') }).catch(() => {})
      throw error
    } finally {
      await app.close().catch(() => undefined)
    }
  })
})
