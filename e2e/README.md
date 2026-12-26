# RedLog E2E tests

Playwright drives the **built** Electron app through `_electron.launch` and its
real windows. Separate from the vitest suite under `test/`. Two workers in CI,
one locally. Each launch has its own temp HOME, with its userData and
single-instance lock inside it, and each worker asks for its own API and
managed-proxy ports (`e2e/ports.ts`). A spec that starts the managed proxy
calls `startManagedProxy` or `useWorkerProxyPort` from `e2e/helpers.ts`, not
`httpCapture.start()` on the project's default port.

## Running locally

```sh
npm run build        # produces out/main/index.js — the tests launch it and never build it
npm run e2e          # every e2e/*.spec.ts
npm run e2e:ui       # Playwright UI mode, for one spec at a time
```

For a focused source run, use `npm run e2e -- e2e/<spec>.spec.ts --reporter=line`
after the build. Node and Electron load the same `better-sqlite3` Node-API
prebuild for the platform and architecture. Installed-only runs with
`REDLOG_PACKAGED_APP` use the package's native modules.

For the bounded settings/source/export check, use the two-file selection in
[Testing RedLog](../docs/TESTING.md#local-iteration-and-process-reuse). Ordinary
settings cases share an app and use separate projects; `export-preview` includes
source connection before export. IPC fault injection stays isolated. Avoid
running an unchanged journey once for source and again for package by default.

Non-HUD journeys using `launchWithTempHome` suppress automatic HUD display only
in the E2E process. HUD acceptance opts in with
`launchWithTempHome(executablePath, { showHud: true })`; direct HUD-specific
launches retain their normal display. The app's HUD default stays on and the
project config is not changed by this fixture.

Under `REDLOG_E2E=1` RedLog puts no window on the screen, takes no focus and
has no macOS Dock icon (#275): a local run does not interrupt whoever is
typing on that machine. The page still renders and can be driven and
measured. `REDLOG_E2E_SHOW=1` (or `launchWithTempHome(path, { show: '1' })`)
shows and focuses the windows as for an operator, for a spec that needs real
OS focus; `REDLOG_E2E_SHOW=inactive` shows them without focus. `showHud: true`
implies `REDLOG_E2E_SHOW=1`. Specs that set it: `hud-overlay` (through
`showHud`), `terminal-session-rotation`, `packaged-smoke`.

This applies on macOS and Windows. On Linux, where e2e runs only on CI under
xvfb, windows behave as for an operator: a never-shown window stalled
Playwright's stability checks, a timeline drag and a `Ctrl+,` shortcut in CI
run 51894019574. A spec that passes on CI can therefore still fail on a Mac
in quiet mode; give such a spec `show: '1'` rather than loosening it.

Specs shown for that reason (drag, real OS focus for a keyboard shortcut, or
Playwright's stability check): `app-shell`, `capture-settings-interaction`
(the settings journey), `timeline-track`, `ui-closeout`. Each launch says why beside its `show: '1'`.
`timeline-density`'s drag test stays on the shared app below. It passed with
a hidden window on Linux (CI run 51894019574, before Linux was exempted);
under quiet mode on macOS or Windows it is unverified, since no e2e has run
there.

## One app per worker

A spec that only needs a project of its own imports `test`, `expect` and
`resetProject` from `./fixtures` instead of `@playwright/test`. Its tests get
`sharedApp`, one RedLog per Playwright worker, and start with
`resetProject(sharedApp, name, { locale })`: the open project closed, the
window's zoom and size and localStorage put back, a new project opened.
`e2e/fixtures.ts` lists what that does not reset. A spec that depends on any
of it keeps `launchWithTempHome`: cold start, restart and crash recovery,
IPC fault injection, patched main-process objects, global settings under
`~/.redlog`, the managed HTTP proxy.

Shared so far: `timeline-density`, `layout-leftovers`, `capture-tiers`, `cleanup-todo-label`, `page-width`, `settings-search-closeout`, `relay-nodes-from-commands`, `scan-preview`, `tunnel-intervals`, `activity-around`, `mask-words`, `reader-scope-then`, `scope-version-signed`, `source-session-picker`, `export-delivery-counts`, `session-markdown-export`, `tcp-lifecycle`.
`caption-controls` keeps its own launch: on the shared app its title bar
kept a button under the OS window buttons that a fresh window lays out clear
of (CI run of #380 at 0beef8bd). That is a product bug, filed as #387; the
spec goes back on the shared app once it is fixed.

## What it covers

A spec is a journey, and journeys that only need a seeded project share one
Electron launch. Four files do that, each a set of `test.describe` blocks named
for the spec that used to be its own file (so `-g timeline-encoding` still
finds it):

- `timeline-track.spec.ts` — the timeline's geometry, encoding, lane bands,
  presentation, modes, toolbar, detail header and virtualisation;
- `timeline-evidence.spec.ts` — what the timeline shows about causes, targets,
  markers and connections;
- `evidence-views.spec.ts` — HTTP history, Search/Activity, transcript,
  filtered export and scope recompute;
- `app-shell.spec.ts` — the picker, navigation, chrome, status bar, rename and
  scope entry.

Each describe resets what a neighbour could leave behind with `resetSharedApp`
(zoom, window size, `localStorage`) and opens a project of its own; none may
read another's state, because a describe retried on a fresh worker finds a
fresh home. Order matters only where a file says so at the top
(`project-flow` first in `app-shell`, `connection-capture` and
`scope-recompute` last in theirs). Everything else is one spec per journey,
named for the journey: `first-run`, `recording-pause`, `export-preview`, and so
on. A journey that restarts the app, needs a pre-seeded home, or changes what
the main process answers stays in its own file. `ls e2e/*.spec.ts` is the list;
this file does not repeat it, because the last copy of that list said the suite
was one smoke test long after it was thirty-seven files.

`helpers.ts` holds the shared launch: a temp `HOME`, a project opened through
the real UI, and view navigation. A spec that writes events posts them to the
running app's own `/api/events` with the token from the temp home, so the path
under test is the real ingest path.

## Placing a seeded event in time

A seed left at receipt time lands in the same 14-pixel cluster bucket as the
project's own genesis rows, and the timeline draws the bucket as one counted
node — `(3 events)` — whose label no longer contains the title the spec is
looking for. The event is there; no per-event locator can reach it. Three
specs failed this way on Windows while CI stayed green, because how many rows
share a bucket depends on the startup event mix and the render density.

Give anything you intend to locate by title its own place in time:

- **markers** — `data.atTimestamp`. Display only: the row keeps its real
  timestamp, and `displayTs` honours the override for `agent_type: 'marker'`
  and nothing else.
- **everything else** — `data.source_timestamp`. `insertEvent` validates it
  (a finite number, not before 2015, not more than a minute ahead) and writes
  it as the row's real timestamp, keeping the raw candidate in `ts_source`. A
  rejected value falls back to receipt time and says so inside the hash.

Two minutes of separation is enough at the usual zooms. `atTimestamp: now` is
the shape to look for when a per-event locator finds nothing.

## What does not run where

A green local run is not full coverage. These are skipped by platform:

| Spec | Skipped unless | Why |
|---|---|---|
| `external-session.spec.ts` | POSIX | the PTY launcher is POSIX-only |
| `managed-http-capture.spec.ts` | POSIX | its mitmdump stand-in is a `#!/bin/sh` script |
| `packaged-session-smoke.spec.ts`, `packaged-command-integrity.spec.ts` | POSIX, Zsh and `REDLOG_PACKAGED_APP` | actual installed package; Linux install CI and macOS acceptance exercise them |
| `packaged-nc-upgrade.spec.ts` | Linux and `REDLOG_PACKAGED_APP` | traditional netcat and real PTY job control |
| `packaged-dependency-install.spec.ts` | macOS, installed package and `REDLOG_PACKAGED_INSTALL_DEPS=1` | explicitly downloads and installs public dependencies |
| `packaged-powershell-matrix.spec.ts` | Windows and `REDLOG_PACKAGED_APP`; `REDLOG_PACKAGED_REAL_PROFILE=1` to go through the operator's real `$PROFILE` | Windows PowerShell 5.1 and PowerShell 7, each through the profile the install wrote; the real-profile mode restores both files byte for byte |
| `export-preview.spec.ts` (write-permission case) | POSIX | real directory permissions; Windows ACL acceptance is separate |

HUD geometry has no permanently skipped case. Platform skips are prerequisites,
not successful acceptance; use the appropriate installed OS before trusting a
change to these paths.

## Layout verification

Use `first-run` for partial setup at wide/narrow sizes, `ui-closeout` and
`capture-settings-interaction` for settings, `export-preview` for dialog bounds,
keyboard focus and unobstructed actions, and `hud-overlay` for the floating bar.
Pure time-map/zoom tests own the math; source wiring checks do not prove layout.
Also resize the native app and inspect wrapping, scrolling and primary actions:
CDP clicks and jsdom cannot establish native hit testing or visual quality.

## CI

`.github/workflows/ci.yml` has an `e2e` job on `ubuntu-latest`, sharded three
ways by spec file (`e2e (1/3)` … `e2e (3/3)`). Each shard runs
`xvfb-run --auto-servernum npm run e2e -- --shard=<n>/3` against a fresh build
and uploads `e2e/screenshots/` and `test-results/` as `e2e-artifacts-<n>` on failure.

`test-results/` then holds `e2e-junit.xml` and, under `e2e-traces/<spec>/`, a
Playwright trace (DOM snapshots and screenshots) of every Electron launch in a
failing spec file, plus a PNG of each window it had open at close
(`traceElectronApp` in `helpers.ts`, kept or deleted by `trace-reporter.ts`).
Open one with `npx playwright show-trace <zip>`. Playwright's own `use.trace`
does not reach `_electron.launch()`, so the helper starts the trace; a launch
that is never closed leaves none. `REDLOG_E2E_TRACE=0` turns it off, and a
run whose `--reporter` replaces the configured ones (the install smokes) records
no trace, because nothing would delete the passing files' traces. There are
one retry in CI and none locally (`retries: process.env.CI ? 1 : 0`). A test
that passes only on the retry is green but is listed by `flaky-reporter.ts`:
a warning annotation, a table in the job summary, and
`test-results/e2e-flaky.json`, uploaded on every run as `e2e-flaky-<n>`. A
test that fails its first attempt in two runs is a regression, not a flake.

It does not wait for the `unit` job. It used to (`needs: unit`), and a red unit
leg then skipped it — a spec could be red on `main` with nobody seeing it. Now
both run side by side and both always report. CI is ubuntu only, so before a
large branch goes up, still run the specs it touches locally.

## macOS launch environment

Run Electron in a normal desktop environment. Under an agent's restricted
sandbox, AppKit can abort before application code runs; see `AGENTS.md` for
the launch permission requirement. A missing first window does not establish
an Accessibility permission problem. Test real capture/privacy prompts
separately; do not grant extra OS permissions to mask a pre-launch failure.
