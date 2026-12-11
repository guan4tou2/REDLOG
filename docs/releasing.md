# Releasing

> **Status:** current  
> **Scope:** how a release and a candidate are cut by `.github/workflows/release.yml`. The steps around a release are the [checklist](RELEASE_CHECKLIST.md); what each package must pass is the [packaged smoke matrix](PACKAGED-SMOKE.md); the script a person follows on an installed build is [Release smoke](RELEASE-SMOKE-TEST.md)  
> **Last verified:** 2026-12-10 for the candidate section, against the run that published `v0.20.0-rc.1`; the rest not re-verified in this pass

RedLog releases are built by [`.github/workflows/release.yml`](../.github/workflows/release.yml). Pushing a `v*` tag to `main` triggers a cross-platform build that packages installers and attaches them to a GitHub Release.

## Cutting a release

```bash
# 1. Bump version in package.json (e.g. 0.1.0 → 0.2.0)
#    Commit the bump alongside a CHANGELOG entry if you keep one.

# 2. Tag and push
git tag -a v0.2.0 -m "v0.2.0 — <one-liner>"
git push origin main
git push origin v0.2.0
```

Before either phase, a `gate` job refuses the tag unless its commit is reachable from `origin/main` and the latest `CI` push run for that exact commit concluded `success` (`scripts/verify-release-ci.mjs`), and the build then checks out that commit rather than looking the tag up again; if CI is still running, wait for it and re-run the release workflow.

The workflow has two phases:

**build** (matrix macOS + Windows + Linux, in parallel):
1. Build renderer + main via `electron-vite build` (the unit suite is not run again here: the `gate` job has already required a green `CI` run on this commit)
2. Package with `electron-builder --publish never` — it prepares native dependencies for the target during packaging, using prebuilt binaries where available:
   - **macOS**: `dmg` and `zip` for arm64 only — `electron-builder.yml` has said Apple Silicon only since v0.9.4, and says why in its own comment
   - **Windows**: `nsis` installer for x64 (no portable build)
   - **Linux**: `deb` for x64
3. Run `npm run verify:package-resources` against the packaged output (release mode; see [Build variants](#build-variants))
4. Upload the installers as workflow artifacts

**release** (single job, after all builds):
6. Download every platform's artifacts and create **one** GitHub Release with all of them via `softprops/action-gh-release`

> The build jobs deliberately do NOT publish. Two concurrent `electron-builder --publish always` jobs race to create the release and produce two release objects for one tag — which is how v0.2.1 first shipped mac-only. Collecting artifacts and releasing once avoids the race entirely.

Unsigned macOS/Windows binaries — no Apple/Microsoft cert configured.

## Cutting a candidate

A candidate is a release whose tag carries a pre-release part: `v0.20.0-rc.1`.
It goes through the same workflow and the same gate. Three things differ:

- **It is published as a pre-release.** The workflow marks any tag with a `-`
  in its name. GitHub keeps the last full release as "Latest", and
  `/releases/latest` keeps answering it.
- **Only a machine that already runs a candidate is offered one.** A machine
  on a full release reads `/releases/latest`, and on Windows the updater does
  not follow pre-releases. A machine on a candidate reads the list of
  published releases and is offered the newest of any kind: the next
  candidate, or the full release once it exists (ruling 98,
  [record](records/2026-12-11/DECISIONS.md) §9). `v0.20.0-rc.1` and
  `v0.20.0-rc.2` predate this and are offered only a full release; the first
  candidate a tester installs is always installed by hand.
- **`package.json` carries the same pre-release version** (`0.20.0-rc.1`), and
  the notes file is `docs/RELEASE-v0.20.0-rc.1.md`. The installer names follow
  the version.

First done for `v0.20.0-rc.1` on 2026-12-10; what was checked on the published
release is in [the record](records/2026-12-10/DECISIONS.md) (§23, §24).
`v0.20.0-rc.2` followed on 2026-12-11
([record](records/2026-12-11/DECISIONS.md), §6 and §7), and `v0.20.0-rc.3` the
same day with the update-check changes (§10, §11).

## Build variants

A package is one of two variants, fixed when it is built. There is no run-time switch between them.

| | **release** (default) | **smoke** |
|---|---|---|
| Built by | every build that does not opt out, including a plain local `npm run build && npx electron-builder …`, and `release.yml` | only `linux-install-smoke.yml` and `windows-install-smoke.yml` |
| `npm run build` | as is | `REDLOG_SMOKE_BUILD=1 npm run build` |
| electron-builder | as is | add `'--config.electronFuses.enableNodeCliInspectArguments=true'` |
| `--inspect`, `--inspect-brk`, SIGUSR1 | refused by the `EnableNodeCliInspectArguments` fuse | accepted |
| `--remote-debugging-port`, `--remote-debugging-address`, `--remote-allow-origins` | removed before the browser starts (`src/main/launch-policy.ts`) | accepted |
| `REDLOG_E2E`, `REDLOG_E2E_*` | ignored (`src/main/test-hooks.ts`): no `/api/events/seed`, no hidden HUD, quit prompt kept | honoured |
| Startup | — | prints `RedLog SMOKE BUILD: test hooks enabled …` on stderr |
| Verify | `npm run verify:package-resources` | `npm run verify:package-resources:smoke` |

Both steps of a smoke build are needed: the environment variable compiles the variant into the main bundle and writes `out/main/build-variant.json`; the electron-builder override turns the inspector fuse back on. Playwright's `electron.launch` needs all three smoke behaviours, so `e2e/packaged-*.spec.ts` and `npm run e2e:smoke` work only against a smoke package. An unpackaged build (`npm run build && npx playwright test`, and `npm run dev`) keeps test hooks in either variant.

The release check fails when the binary's inspector fuse is on, or when `build-variant.json` inside `app.asar` says `smoke`. The smoke check fails on the reverse. In both, the fuse and the main bundle have to agree. `release.yml` must never set `REDLOG_SMOKE_BUILD` or override `electronFuses`; `test/build-variant.test.ts` checks this.

## Manual trigger

The `workflow_dispatch` input lets you re-run for an existing tag from the Actions tab. The tag must already exist on `main`.

## Signing (not enabled)

Neither macOS nor Windows binaries are code-signed. Consequences:

- **macOS**: users must right-click → Open on first launch (Gatekeeper warning)
- **Windows**: SmartScreen may block; users see "Unknown publisher"

To enable signing, add these secrets and remove `CSC_IDENTITY_AUTO_DISCOVERY: false`:
- `CSC_LINK` + `CSC_KEY_PASSWORD` (macOS Apple Developer .p12)
- `WIN_CSC_LINK` + `WIN_CSC_KEY_PASSWORD` (Windows Authenticode .pfx)

## Local dry-run

```bash
# macOS (on a Mac)
npm run build && npx electron-builder --mac --publish never

# Windows (on Windows)
npm run build && npx electron-builder --win nsis --x64 --publish never

# Linux (on Linux)
npm run build && npx electron-builder --linux deb --x64 --publish never
```

Output ends up in `dist/`. electron-builder handles native dependency
preparation for the target. `better-sqlite3` uses the same Node-API prebuild
for Node and Electron on a given platform and architecture.

## Version bump checklist

- [ ] `package.json` → `version`
- [ ] `README.md` badge/version reference (if any)
- [ ] Commit + push
- [ ] `git tag -a vX.Y.Z -m "..."`
- [ ] `git push origin vX.Y.Z`
- [ ] Watch the Actions run; verify artifacts appear on the Release page
