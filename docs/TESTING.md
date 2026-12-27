# Testing RedLog

> **Status:** current  
> **Scope:** test layers, commands and who owns which coverage  
> **Last verified:** 2026-12-23 at `main@35b2c01e`: the commands against `package.json`, and the CI description against `.github/workflows/ci.yml`. The skip counts and the coverage table were not re-verified

Use the smallest test layer that proves the behavior. The current suites are
`test/` (Vitest) and `e2e/` (Playwright/Electron); installed-package journeys
reuse `e2e/` against an actual executable. Historical results are not new runs.

目前覆蓋、證據等級與 macOS 優先的剩餘驗收集中在
[Spec 064 測試覆蓋矩陣](../specs/064-recording-first-workspace/test-coverage-matrix.md)。
各次執行的結果留在 dated record；不把一次完整回歸變成本機每次修改的必跑清單。

## Commands

The full suite runs on GitHub CI (owner decision, 2026-12-25). Before pushing,
run locally only what the change reaches:

```sh
git fetch origin main
npm run typecheck
npm run test:changed            # or: npx vitest run test/<file>.test.ts
npm run build && npx playwright test e2e/<spec>.spec.ts --reporter=line   # affected specs only
```

1. Locally: typecheck and the affected tests (`test:changed` or single files,
   and the affected e2e specs).
2. Push early as a draft PR. CI runs `npm run verify` and e2e on every
   platform.
3. When CI fails, rerun only the failing files locally.
4. Merge only when CI is fully green; a local result never replaces it.

Batch pushes: every push runs the whole matrix and the macOS runners queue.
Real macOS desktop operations and installed-package acceptance stay local (the
table below). A full local `npm run verify` is allowed through `heavy` but is
not required.

`npm run verify` runs the five gates in CI's order — `typecheck`,
`verify:specs`, `verify:architecture`, `verify:i18n`, `npm test` — and stops at
the first that fails. `CLAUDE.md` §"Before you push" says why the order matters.

`npm run build` produces the app bundles for `csp-production` and
`bundle-requires` and prepares the optional AI packages and export worker.
`npm test` prepares those two unit-test artifacts via `pretest`. Direct Vitest
runs check for them at startup and ask for `npm run build` if either is missing.
The bundle and renderer checks need the full app build.

`better-sqlite3` uses the same platform-specific Node-API 10 prebuild in Node
and Electron. If SQLite fails to load, check the runtime's Node-API version
and the installed package for that platform and architecture.

| Purpose | Command | What it proves |
| --- | --- | --- |
| One behavior | `npx vitest run test/<file>.test.ts` | The selected domain, storage or rendered behavior. |
| Local iteration | `npm run test:watch` | Vitest watch mode. |
| Gates + offline track | `npm run verify:fast` | `verify`'s four gates in CI's order, then `test:unit` instead of `npm test`: no shell, PTY, port, build or e2e. Leaves out the native track, so it is not the CI bar. `test/typecheck-guard.test.ts` keeps it in step with `verify`. |
| Offline unit track | `npm run test:unit` | Every file that starts no process, opens no socket and watches no file; runs inside a command sandbox. See "Two tracks". |
| Native track | `npm run test:native` | The files in `test/native-tests.json`: real shells, PTYs, loopback servers, spawned helpers. |
| Changed source unit tests | `npm run test:changed` | Prepares the unit-test artifacts, then uses Vitest's import graph against `origin/main`; no automatic pass when no tests are selected. |
| Source app journey | `npm run build` then `npm run e2e -- e2e/<file>.spec.ts` | Real Electron/IPC interaction with isolated test homes. |
| Core source workflows | `npm run build` then `npm run e2e:core` | Export/delivery, evidence/query/Session/return and network recovery; 33 cases in 3 files. Other affected journeys must be selected explicitly. |
| Whole source journey suite | `npm run e2e` | All source journeys; explicit platform/installed-only skips remain skips. |
| Package contents/signature | `npm run verify:package-resources` after packaging | Shipped adapters, verifier, manifests and macOS resource seal. |
| Installed app | Build the **smoke** variant ([releasing.md](releasing.md#build-variants)), set `REDLOG_PACKAGED_APP` and run the relevant `e2e/packaged-*.spec.ts` | The actual installed executable and shipped resources. A release package refuses Playwright's `--inspect` and remote debugging. |
| Strict installation result | `node scripts/verify-smoke-report.mjs <report.json>` | Every selected test passed, with no skip, flaky result or `not-exercised` annotation. |
| Release CI gate | `RELEASE_TAG=v<version> GITHUB_REPOSITORY=<owner/name> node scripts/verify-release-ci.mjs` (needs `gh` auth and a full clone) | The tagged commit is on main and its latest CI push run succeeded. |
| Release asset contract | `RELEASE_TAG=v<version> node scripts/verify-release-assets.mjs <directory>` | All versioned installers and Windows updater metadata match the actual files. |

本機安裝版的預設驗收只跑 recording/delivery/restart 一條流程：

```sh
# 只列出範圍，不啟動 App，也不要求已安裝候選。
npm run e2e:smoke -- --list

# 正式執行需明確指定候選與 commit。正常 2 次啟動：初次 + 重啟讀回。
REDLOG_PACKAGED_APP='/absolute/path/to/RedLog' \
REDLOG_EXPECTED_BUILD="$(git rev-parse --short=8 HEAD)" npm run e2e:smoke
```

入口會先檢查 executable、commit 及 mitmdump，再啟動單一 packaged-smoke；不自動 retry、不加其他 suite。JSON report 每次存入獨立暫存資料夾，離開前沿用 `verify-smoke-report.mjs` 拒絕 skipped／flaky／not-exercised。About 在同一 App 開始時檢查，不為版本查核另啟動一個 App。直接執行原有 Playwright 命令仍可用於 CI 或刻意指定的驗收。

以上 commit 必須是產生該安裝包的乾淨 checkout；測另一個已知候選時明確指定它的 Build，不能把目前來源版本套到舊安裝包。

### Two tracks

The suite is one Vitest run in two parts:

- `npm run test:unit` runs every file that starts no child process, opens no
  socket (listening or connecting) and sets no OS file watch (`fs.watch`, which
  chokidar uses). It needs no shell, no PTY, no port and no network, so it runs offline and inside an agent's command sandbox. It is the
  run to repeat while editing.
- `npm run test:native` runs the files listed in `test/native-tests.json`:
  real bash, zsh and PowerShell, PTYs, loopback collectors and proxies,
  spawned helpers. Outside a sandbox only.
- `npm test` and `npm run verify` run both, as before. CI runs `npm test`, so
  its shards, the duration plan and the per-OS skip baseline are unchanged.
- `node scripts/test-tracks.mjs platform` runs the files whose result can
  depend on the OS: the native files, the unit files that read the platform
  (`process.platform`, `path.sep`, `homedir()`, `requires(...)`), and every
  file `test/skip-baseline.json` lists for this OS. On a pull request CI runs
  the whole suite on ubuntu and this track on windows (one leg) and macos (two
  legs). A push to main, a manual CI run, and a pull request that changes the
  test machinery (ci.yml, the Vitest config and setup, `test/helpers/`, the
  `test/*.json` lists, the dependencies) run the whole suite on every OS. A
  unit-track failure that shows only on windows or macos therefore surfaces on
  main's run; run the CI workflow by hand on the branch to see it first.

Which track a file is in is not a naming convention. `test/setup.ts` records,
in every file of every run, each child process started, each socket that
listens, connects, binds or sends, and each `fs.watch`
(`test/helpers/native-use.ts`), and fails a file that did any of these and is not in `test/native-tests.json`. A unit file
that starts using a port fails the next `npm test`, locally and in CI, with the
call named.

The list is rewritten from records, not by hand. CI's unit legs keep each
file's record beside the JUnit report (`unit-report-<os>-<n>/native-use/`);
after a change in what files do, download a main run's reports for every OS and
run `node scripts/test-tracks.mjs update <dir>...`. A file that uses the
machine only on one OS (a Windows-only spawn) is native everywhere. A file whose
every case skips leaves no record, because Vitest runs no hooks for it, and
keeps the track it had; the gate sees it once a case runs.

`test/setup.ts` also gives each file, on POSIX, an empty `HOME`, and removes
the proxy variables of the shell the suite started from, so a run on a
developer's machine or in a sandbox sees what a CI runner does: no RedLog
installed under `~/.redlog`, no sandbox proxy handed to terminal panes. A test
about either sets its own.

Before you push, `npm run verify` is still the bar: the unit track alone leaves
out every real-shell and loopback test.

## Local iteration and process reuse

Run the affected fast tests while editing. The ordered full gates run on CI
for each pushed candidate, so push a coherent candidate rather than every
commit. A new failure or product change is a reason to rerun its affected
checks locally.

Use one Electron process for a normal user journey, with a fresh project and
reset preferences/viewport for independent settings cases. Keep separate
processes for replaced IPC handlers, machine-wide plugin mutations, updater
restart tests and actual startup/installation differences. Reusing those blindly
would trade desktop interruptions for contaminated results.

本機依變更選一條，不把下表全部串跑：

| 變更 | 選取 | 正常 App 啟動次數 |
| --- | --- | --- |
| 候選安裝包／資源／recording 交付基線 | `npm run e2e:smoke` | 2，包含刻意重啟 |
| 外部 Shell 接入或匯出 UI／失敗恢復 | `e2e/export-preview.spec.ts` | 1，8 cases 共用 |
| Activity／搜尋／saved-content Reader | `e2e/http-body-search.spec.ts` | 1 |
| 首次設定操作流程 | `e2e/first-run.spec.ts --grep 'the first run'` | 1，14 cases 共用 |
| AI provider parser／privacy | 選對應 provider 或 privacy case | 每個被選的隔離案例 1 次 |
| 改設定元件與 source workflow | 先 Vitest；必要時才選 capture-settings-interaction | 完整檔案 3 次，包含 2 個隔離故障案例 |

上表單檔選取形式為 `REDLOG_PACKAGED_APP=... npx playwright test <selection>`；有 package 就優先使用它，沒有才使用 source。不為同一未變行為在 source／package 各跑一次。Shell、原生權限及重啟的適用性仍需如實記錄。

重建包先查 resources、簽章、hash 與來源狀態，再跑受影響的 installed smoke；只改 Build metadata 不重跑 AI 安裝／授權和全部 FirstRun。整套 `npm run e2e` 保留給 CI 或有明確理由的全量回歸，不是本機小修改的預設。

Renderer tests own draft state, stale replies, policy controls and messages;
storage tests own atomic receipt writes and project isolation. E2E retains only
cross-layer recording/delivery, failure recovery and actual layout/focus behavior.
Do not add another test whose only assertion is that an already-exercised
control exists. Native manual checks are for remaining OS-specific interactions,
not another replay of every passed CDP journey. Non-HUD shared-helper
launches keep the HUD hidden in the test process without changing its product
or project default. HUD-specific tests request `showHud: true`; a hidden HUD
fixture does not verify default HUD visibility.

## Coverage owners

| Requirement | Primary tests |
| --- | --- |
| Plain Zsh command/output/exit and terminal behavior | `zsh-auto-capture.pty`, `zsh-engagement-100.pty`, `zsh-transparency.pty`, `relay-pty-boundary` |
| Plain Bash command/output/exit and terminal behavior (bash 3.2 on macOS) | `bash-auto-capture.pty`, `bash-transparency.pty`, `bash-redlog-command.pty` (stop/start/mode/class) |
| Explicit `redlog-session` PTY: output kept, exit status, slave held until reaped | `external-session` |
| Debug log switch (machine-wide flag file, helper + app trace, no output text) | `debug-log`, `about-debug-log`, `external-session` |
| Hook transport, identity, spool and outages | `shell-*`, `spool-replay`, `per-project-token`, `powershell-*` |
| Capture setup, preparation/cancel and recovery | `capture-preparation`, `first-run`, `terminal-enrollment`, `dependency-cancel` |
| HTTP readiness, actual requests and proof | `managed-proxy-readiness`, `http-verification`, `managed-http-capture`, `packaged-smoke` |
| Query/filter/export and evidence integrity | `query-*`, `export-plan*`, `filtered-export`, `redlog-verify`, `packaged-smoke` |
| Project/pane isolation and saved recordings | `terminal-session-rotation`, `packaged-session-smoke`, `packaged-command-integrity` |
| UI tokens/contrast | `design-tokens` owns numerical contrast; `design-rules`/`design-palette` own source conventions. |
| Plugin manifests/contributions/trust | `plugins`, `starter-pack`, `builtin-tools-pack` |

File stems refer to `test/*.test.ts(x)` unless a journey is under `e2e/`.
Producer tests must compare real command output, exits and artifacts. Seeded
UI events prove rendering and interaction, not producer coverage.

## CI and platforms

- CI runs the five gates, the build and skip accounting on Linux, Windows and
  macOS; Electron source journeys run on Linux. A green Linux result does not prove macOS PTY behavior.
- Linux package smoke installs/removes the x64 DEB and checks real capture,
  HTTP(S), export/restart and cancellation. Windows smoke installs/removes NSIS
  and checks native PowerShell plus capture/export. Both require strict JSON.
- Installed-only, native WSL, performance and public dependency-download tests
  have explicit prerequisites/opt-ins. Do not delete them merely because a
  source-only run skips them, or count them as passed.
- Manual download, desktop launch, trust prompts and first-install friction use
  [the release walkthrough](RELEASE-SMOKE-TEST.md). Exact prior package results
  and remaining limitations are in [the package matrix](PACKAGED-SMOKE.md).

### What each unit leg does not run

A skipped test reports green, so the skips are counted. Each unit shard in
`ci.yml` (`unit (<os>, n/m)`) builds, runs its part of Vitest and uploads its
JUnit report. Then `unit skips (<os>)` runs `scripts/verify-skip-baseline.mjs`
against all of that OS's shard reports, even when Vitest failed, and fails
when a shard's report is missing.

Which files a shard runs is decided by duration, not by count:
`test/helpers/duration-sequencer.ts` deals the files longest first to the
least loaded shard, by the per-OS times in `test/shard-timings.json`, and
`test/shard-plan.test.ts` checks that every file is in exactly one shard. A
new file weighs a default until the next refresh. To refresh after the suite's
shape has changed, download a main run's `unit-report-<os>-*` artifacts and
run `node scripts/shard-timings.mjs --platform <linux|darwin|win32>` on that
OS's reports.

- `test/skip-baseline.json` records, per OS, the skipped-case total, which
  files may skip and how many, and `mustRun` files that may not skip at all.
  More skips, a new skipping file, a skipped or missing `mustRun` file: the
  check fails. Fewer skips print a notice; lower the baseline in the same change.
- `test/capabilities.json` says what each OS has. CI sets
  `REDLOG_CI_CAPABILITIES=1`; then a file asking `requires('<capability>')`
  (`test/helpers/requires.ts`) for a `required` capability that is missing
  fails instead of skipping, and so does the leg. `unknown` is reported, not
  failed. Locally nothing is required: a missing capability skips the file and
  prints one line saying which and why.
- The baseline is a file in the repository, not another ref, so a run on
  `main` checks as much as a run on a branch.

From the 2026-11-12 run (after this accounting moved the build before Vitest):

| Leg | Skipped cases | Not executed there |
| --- | ---: | --- |
| ubuntu | 31 in 10 files | opt-in perf suites (`*-perf`, ratio checks), `zsh-latency`, `zsh-nc-upgrade` (needs traditional nc), Windows-only ACL and Git Bash tests |
| macOS | 34 in 11 files | as ubuntu, plus 3 `bash-hook-prompt-command` cases (bash ≥ 5.1) |
| Windows | 727 in 73 files | every zsh/bash PTY, relay and `shell-*` test, POSIX file modes, `zsh-class-cache`, part of `command-class` — the bash adapter that Git Bash runs is not exercised beyond `git-bash-direct-send` |

All three legs run the SQLite-backed tests (`better-sqlite3` required) and the
built-renderer CSP and bundle checks. `test/capabilities.json` marks Windows
`bash` unknown: the leg reports what `bash` resolves to there.

### Why the gates run this way

`CLAUDE.md` §"Reading a gate's result" has the rules. These are the failures
they come from.

- **A comparison with `main` that was free on `main`.** `verify:i18n` compares
  HEAD with its merge base with `origin/main`. On `main` that base is HEAD. When
  the gate shipped, `actions/checkout` used its default `fetch-depth: 1`, so a
  branch had one commit and no base to find: green on `main`, red on every PR.
  `git fetch --depth=N` on a complete clone brings the same fault back.
- **A red gate that hid a red spec.** `e2e` used to need every unit leg and was
  skipped when one failed. While the i18n gate failed on every PR,
  `e2e/screenshot-capture.spec.ts` was red on `main` and no completed e2e run
  showed it. The two jobs now run side by side.
- **Skips that read as passes.** `test/csp-production.test.ts` checked the built
  renderer and skipped on every leg while the build ran after Vitest. 78 files
  caught any import error and skipped, so a `ReferenceError` in a `src` module
  turned a whole file grey. Each leg now builds first and counts its skips.
- **Cancelled runs on `main`.** On a PR a new push cancels the run in progress.
  On `main` each merge gets its own run, so every commit there is checked whole.

Skip accounting is a CI step, not one of the five gates: the counts are per
runner image. To see what it will say, run Vitest with `CI=1`, then
`node scripts/verify-skip-baseline.mjs --platform <linux|darwin|win32>`.

### Export workload at project scale

`test/export-workflow-perf.test.ts` is opt-in (`REDLOG_PERF=1`) and drives the
real preview, approve and execute IPC for JSON, NDJSON, bundle and HAR. Size and
a stall bound come from the environment; with none set it is the original
3,500-event workload and asserts no timing. Run it alone, on a build with
`out/main/export-worker.js` (`npm run build:export-worker`).

| Variable | Meaning | Default |
| --- | --- | ---: |
| `REDLOG_PERF_SHELL` | shell events | 2500 |
| `REDLOG_PERF_FLOWS` | HTTP exchanges, two events each | 500 |
| `REDLOG_PERF_OUTPUT_LINES` | stdout lines per shell event | 512 |
| `REDLOG_PERF_MAX_STALL_MS` | fail if any format's longest main-thread stall exceeds this | none |
| `REDLOG_PERF_TIMEOUT_MS` | test timeout | 120000 |
| `REDLOG_PERF_REPORT` | write the JSON result here | none |

About 198k events (150,000 shell, 24,000 exchanges) with small payloads:

```sh
REDLOG_PERF=1 REDLOG_PERF_SHELL=150000 REDLOG_PERF_FLOWS=24000 REDLOG_PERF_OUTPUT_LINES=4 \
REDLOG_PERF_TIMEOUT_MS=3600000 REDLOG_PERF_REPORT=/tmp/export-198k.json \
npx vitest run test/export-workflow-perf.test.ts --no-file-parallelism
```

Add `REDLOG_PERF_MAX_STALL_MS=<ms>` to turn the longest stall into a pass/fail
check. Pick the bound from a measured run on the same machine; a number from
another machine says nothing. The fixture is synthetic, so this does not stand
in for the original Windows workload tracked in
[#19](https://github.com/guan4tou2/REDLOG/issues/19) (#660 in the repository before 2026-12-09). The smaller, always-on
guard against a main-thread scan is `test/export-main-thread-stall.test.ts`.

### Shell hook cost per command

`scripts/measure-hook-hot-path.mjs` (#25) times what the bash and zsh hooks add
to one command, on a real pseudo-terminal: from the line written to the next
prompt drawn, against a bare shell driven the same way. It runs each shell in
six states (recording, a native-class command, no project open, RedLog down
with and without a project identity, `redlog stop`) and prints p50 and p95.
A second pass wraps every hook function and every program the hook starts in
a timing shell function and prints where the time goes; bash 3.2 has no
`EPOCHREALTIME`, so it gets call counts only. It is a measurement, not a gate.

```sh
node scripts/measure-hook-hot-path.mjs --n 200 --shells zsh,bash=/bin/bash,bash=/path/to/bash5 --json /tmp/hook.json
```

`--hooks <dir>` measures another copy of `hooks/`, such as the one before a
change. A PTY cannot be opened inside an agent sandbox; run it outside one.

## Races a test cannot reproduce

Some loss only happens under load: #333 (a number from the repository before
2026-12-09) lost a short command's output in about
1% of runs with the CPU saturated, and never in an idle suite. Do not add a
stress loop that passes when idle — it proves nothing and reads as coverage.
Measure the rate with the real helper under load, find the mechanism, then pin
the *property that removes it* (`external-session`: the parent keeps the PTY
slave until the child is reaped) and confirm the test fails against the old
code before trusting it.

When a capture report arrives without a cause, ask for the debug log first:
Settings → About → Debug log, reproduce, attach `~/.redlog/debug.log`. It holds
event names and sizes only, never command output.

## Keep the suite focused

日常修改先用 `test:changed`，需要跨 IPC／磁碟證據時選該功能的 E2E；共用查詢／交付流程可用 `e2e:core`。完整 `npm test` 與 CI Electron shards 保留原規則，不以核心選取取代提交／發版門檻。上輪的 118 是一次整合驗收選取，不是每次改動都要重跑的固定流程。

`test:changed` 需要已更新的 `origin/main`。Vitest 依 import graph 選取；動態檔案、Shell hooks、打包資源不保證被追蹤，仍按本文件的 coverage owners 明確指定。設定或 package 改動可能觸發全量，沒有選到測試也不代表功能已驗證；不使用 `passWithNoTests` 或刪除平台測試製造通過。

`e2e:core` 不包含首次接入、插件／AI 安裝、OS 權限與全部視覺操作；相關變更仍加選 `first-run`、`plugin-explore`、`capture-settings-interaction`、`official-agent-capture` 或安裝版 smoke。它不另造一套簡化 fixture，也不把單一按鈕的存在當作完整使用流程。

已收斂的重複守門與保留的行為責任：

| 移除的 source-string suite | 保留／補強的行為測試 |
| --- | --- |
| `shared-event-filter`（6 cases） | `shared-filter-views`：各視圖實際請求與搜尋分頁；`events-ipc-count-match`：偽造 renderer scope 不得擴大 direct／paged／parsed／HTTP 查詢 |
| `transcript-completeness`（3 cases） | `transcript-completeness-ui`：讀取失敗、下一頁失敗、已載入內容與部分 Markdown |
| `http-flow-query-contract`（2 cases） | `http-auto-load`、`http-flow-page`：實際 flow 分頁、失敗、上限與載入更多 |

App-shell 的五個子頁籤往返由 Targets／Evidence 兩條原有流程負責，不再額外重播相同導航。HTTP seed 每次檢查寫入結果，呈現以 locator assertion 等待，不用三段固定 sleep。

Prefer observable behavior over assertions about source spelling. Keep unique
regressions for lost evidence, wrong attribution, privacy and terminal control.
Remove a duplicate only after identifying its retained coverage owner. An
obsolete requirement belongs in history, not a permanently skipped runnable
test. UI snapshots and a window opening do not prove successful recording.

The 2026-10-24 cleanup removed seven duplicate source-expression assertions
from `timeline-geometry-units`: zoom behavior remains in the `timeline-geometry`
describe of `e2e/timeline-track.spec.ts`,
gap detection/inversion in `timeline-time-map`, and viewport anchoring in the
presentation E2E. The three remaining source integration guards are now named
`timeline-track-wiring`; they are not visual acceptance. The obsolete dropdown
clipping check in `export-preview` now measures the current dialog's viewport
bounds and whether its action can actually receive a pointer click.

For manual layout acceptance, cover wide and small desktop windows, both
locales where wrapping differs, and empty/partial/error states. Inspect settings
navigation and content separately, long paths/URLs, scrolling, keyboard focus
and fixed action bars. Save exact app revision and screenshots with the dated
acceptance record; do not treat old screenshots as a new pass.

The former Part 1–6 option/audit matrix (including G-* references in historical
tests/specs) is [archived](archive/TEST-MATRIX-2026-10-16.md). It is not the
current procedure or an assertion that those historical gaps remain open.


## 發送內測候選

公開 release 與本機候選不能只靠 package.json 的版本號區分。App 的「關於」顯示版本與 build commit；`+local` 明示建置含未提交檔案，沒有 Git 資訊時顯示 `unknown`。正式內測交付使用乾淨、已提交的來源，附 OS／架構與 SHA-256；不要把本機檔案上傳覆蓋已發布的同版 asset。

Mac 內測安裝檔可使用獨立名稱，且不觸發發版：

```sh
npm run build
REDLOG_BUILD_ID=$(git rev-parse --short=8 HEAD) npx electron-builder --mac dmg --arm64 --publish never '-c.artifactName=RedLog-${version}-internal-${env.REDLOG_BUILD_ID}-${arch}.${ext}'
```

這不改動正式版本、更新 feed 或現有 release 檔名。發給第一次使用者的是指定安裝檔與使用者指南，不是原始碼開發流程。

安裝包的 Activity／大型輸出驗收可直接沿用同一工作流程，並核對 About 的 commit（不硬寫 UI 版本號）：

```sh
REDLOG_PACKAGED_APP='/absolute/path/to/RedLog.app/Contents/MacOS/RedLog' \
REDLOG_EXPECTED_BUILD="$(git rev-parse --short=8 HEAD)" \
npx playwright test e2e/http-body-search.spec.ts --reporter=line
```

直接執行 Activity spec 時，`REDLOG_EXPECTED_BUILD` 選用；`e2e:smoke` 則必填。指定時必須在 About 實際看到精確 Build，`+local` 不當作乾淨候選通過。electron-vite 讀 ESM 設定時建立的 `electron.vite.config.<timestamp>.mjs` 是編譯產物；應由根目錄 `.gitignore` 排除，不能因此略過真正的 tracked／untracked 來源修改檢查。
