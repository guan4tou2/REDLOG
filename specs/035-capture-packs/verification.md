# Verification: Capture Packs

## RED

`test/capture-packs.test.ts` against unchanged code failed to load:
`Cannot find module '/src/core/capture-packs'` — no pack model existed, the
default config had the six member `enabled` keys and no `packs`, and no pack
manifests shipped.

## GREEN

- `capture-packs`: 7 pass — defaults (packs off, member keys gone); no source
  file reads a removed key; each pack ships a bundled manifest; `isPackOn`
  needs both the project switch and an active plugin; health switches member
  rows through `packs.<id>` and drops a pack whose plugin is not active.
- `capture-pack-group`: 2 pass — the switch writes `packs.<id>`, member tuning
  shows only while on, a plugin-disabled pack says so instead of a switch.
- `capture-health` (15), `config`, `tailer-naming`, capture readiness and
  onboarding fixtures updated to `packs.*`; e2e `connection-capture` uses the
  pack switch and `packs.hostMonitors`.
- Full suite outside the sandbox: 217 files pass. Typecheck, production build,
  `verify:architecture` and `verify:specs` pass. E2E runs in CI.

## Gates

| Gate | Result | Date |
|------|--------|------|
| Clarify | 4 answered (split, pack switches only, screenshots stay a setting, per-project switch + global plugin) — in spec.md | 2026-09-24 |
| Checklist | `checklists/requirements.md`: 5 items, all pass | 2026-09-24 |
| Analyze | 2 findings fixed: the health-omission test passed vacuously because tests load no plugins (now mocks active and disabled packs explicitly); the old AI switch applied only on project reopen (now applied on save) | 2026-09-24 |
| Converge | 2 findings fixed: the architecture gate flagged an unused `CAPTURE_PACK_IDS` export; the e2e connection test still toggled the removed switch | 2026-09-24 |

## 2026-12-22: the pack layer is removed (#138 S1)

Owner decision 2026-12-22. What changed is in the note at the head of
[spec.md](spec.md); this is what was checked.

- `test/optional-capture.test.ts` (25, replaces `capture-packs`): all four
  switches default to off; no source file reads a removed key, and only
  `config.ts` and `optional-capture.ts` name the pack keys; no pack manifest
  ships. The conversion table: members absent in a pack that is on (on); a
  member switch off in a pack that is on (off); a pack off with the member
  switch absent, and with it `true` (off); a pack value that is not `true`
  (off); a pack whose plugin is disabled on this computer (off); a file with
  both the old keys and the new one (the old keys decide). The same through
  `loadConfig` and `prepareOpenConfig` with a throwaway home: after the open
  the file has `optionalCapture` and neither old key. The plugin loader lists
  no row for a disabled pack id.
- `test/optional-source-row.test.tsx` (6, replaces `capture-pack-group`): the
  switch writes `optionalCapture.<source>` and nothing else; tuning shows only
  while on.
- `test/config-apply.test.ts`: each switch plans its own step and no other;
  turning one switch on and off starts and stops that one source; a plugin
  change no longer restarts them.
- `test/config-audit.test.ts`: a change to any `optionalCapture.<source>` is a
  row of `config_changed` at that path.
- `test/config-legacy-golden.test.ts`: twelve fixtures. `hand-packs-with-members`
  is a file as the last pack build wrote it; `written-optional-capture` is one
  as this build writes it.
- Gates on the branch: `typecheck`, `verify:specs`, `verify:architecture`
  (541 source files) and `verify:i18n` (20 strings removed) pass. Vitest, the
  36 changed files and six that read the locale and settings index: 42 files,
  497 pass, 9 expected failures, 1 skipped. `npm test` as a whole was not run
  locally; CI runs it.
- e2e on Windows: `timeline-evidence` 20 pass, including the connection switch.
  `e2e/source-recovery.ts` is POSIX-only and did not run here.
- In the built app on Windows, with a throwaway home: three rows, each with one
  switch; turning the file watcher on set `optionalCapture.fileWatcher` and
  moved only that health row to ready; the PowerShell row is on Commands &
  terminal; Plugins lists the two official AI integrations and nothing else.
  A project file rewritten to `packs.hostMonitors: true`,
  `packs.windowsOutput: true`, `packMembers.fileWatcher: false`, with
  `pack-windows-output` disabled in `state.json`, opened with the process and
  connection monitors on and the file watcher and transcript follower off, and
  the file on disk had only `optionalCapture`.

Not checked: macOS and Linux screens. A pack whose plugin was missing or
failed to load for a reason other than being disabled leaves no record, so a
project with that pack `true` reads as on.
