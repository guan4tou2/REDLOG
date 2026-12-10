# Packaged smoke results — 2026-10-15

> **Status:** record — results of 2026-10-15, for the package and commit each section names  
> **Scope:** installed-package smoke results. Moved on 2026-12-10 from `docs/PACKAGED-SMOKE.md`, where these were the sections titled "2026-10-15 historical candidate results (superseded package)"; "2026-10-15 sealed macOS and native Kali follow-up"; "2026-10-15 installation follow-up". The text is unchanged; only relative links were re-based. "Below" and "above" in it refer to that file as it then was.

## 2026-10-15 historical candidate results (superseded package)

The recording results below remain valid, but this DMG must not be distributed
as the current candidate: a later strict bundle verification found Electron's
stale linker signature with no sealed resources. See the sealed candidate
follow-up below for the replacement artifact and its separate results.

Product revision `1606a2c`; verification revision `bae0415` changes only two
E2E fixtures. Both are on PR #335 of the repository before 2026-12-09.
The macOS ARM DMG SHA-256 is
`9d964ea671e39d3441e1c3c8f216841feacdedee6582655dca49783572180686`.

| Environment | Actual result | Limit |
| --- | --- | --- |
| Installed macOS ARM DMG copy | 27 journeys PASS, including actual missing-tool installation, 100 ordinary Zsh commands in 48,796ms, HTTP/HTTPS, filtered export, projection verifier, restart and project rotation/privacy | Isolated HOME, not a clean OS or downloaded/quarantined launch |
| Windows x64 NSIS clean runner | [Run 38580377642](https://github.com/guan4tou2/REDLOG/actions/runs/38580377642) PASS: package resources, clean precheck, install, own-profile first launch, native PowerShell, HTTP/HTTPS, eligible evidence before/after loopback, shipped verifier, no unexpected skips, uninstall | Does not test portable, WSL or every interactive tool |
| Linux Electron CI | [Run 38580377607](https://github.com/guan4tou2/REDLOG/actions/runs/38580377607): 131 PASS / 5 explicit SKIP | Built source output on Ubuntu, not a Kali installer |
| Kali 2026.3 ARM container | Actual Zsh/Bash stdout, stderr, exit and source identity PASS | Not a desktop VM, installer or shell-upgrade acceptance |

The same head's Windows unit suite has 3,281 PASS / 340 SKIP; Ubuntu has
3,596 PASS / 21 SKIP. Skips are not evidence of supported behaviour.
The earlier 1606a2c Linux E2E run had two fixture failures; those are retained
in the verification history. Current conclusions above use bae0415's runs.

Still required: Windows portable, Windows App + native WSL, Kali desktop
package/first-enrollment/job-control acceptance, and macOS actual download
quarantine/Gatekeeper, Dock launch and notarization. Spec 047 T010, Spec 052
T044/T045 and Spec 056 T015 remain unchecked for these reasons.
An ARM guest result must identify its architecture; it does not validate the
published Linux x64 installer. There is no merge or release claim here.

## 2026-10-15 sealed macOS and native Kali follow-up

The resource gate now runs `codesign --verify --deep --strict` on macOS.
It rejected the former app because its linker signature had no resource seal.
The replacement build uses explicit ad-hoc signing and the entitlements needed
for Electron/native modules. Verification passes on both the built app and the
copy installed from a read-only DMG mount. Modifying one shipped hook in a
throwaway copy makes verification fail. Ad-hoc signing does not authenticate
a publisher or provide notarization; Gatekeeper's read-only assessment still
rejects this candidate. No system policy was disabled.

Replacement macOS ARM DMG SHA-256:
`7a6dbbea8ce02022727ba3af710ad5f3e6da1565a1973df3e447dad942f431af`.
Its installed-app journeys: 26 PASS / 1 opt-in dependency-install SKIP.
After explicitly isolating Electron's user-data directory as well as HOME,
the changed 100-command and PTY-helper journeys both PASS again (62,432ms
for the 100-command interval). All four POSIX installed-only drivers now assert
`app.isPackaged`; selecting a source executable cannot satisfy them.
The actual missing-tool follow-up is separate from those 26 checks; an initial
attempt hit the existing 180-second download/install bound and is retained as
a failed run. Do not count that skipped or failed case as passed.

An operator-approved, isolated Kali 2026.3 **ARM64 desktop VM** now has an
experimental DEB built from `bae0415`. The operator installed it with apt;
all subsequent app/project/profile data use temporary homes. Original VMs and
their profiles were not changed. The guest network stays disabled; connection
tests use only its own loopback address.

- 100 ordinary Zsh commands: exactly one end row each, stdout, stderr and
  exit codes verified in the installed app. Recording interval 52,670ms;
  enrollment plus verification 52,828ms. This excludes installing the DEB and
  the operator's setup time, so it does **not** satisfy SC-001's stopwatch.
- Five explicit PTY sessions, automatic command capture, search and byte-for-
  byte profile removal PASS. Project rotation, per-pane stop/privacy and
  recording verification PASS on the same installed app.
- Native loopback `nc`: real Ctrl-Z/jobs/`stty raw -echo; fg`, peer data after
  resume, and all three descriptors still attached to `/dev/pts/` PASS against
  bare and enrolled shells. The start is `class: native`; the end is explicitly
  `metadata-only` / `interactive`. The first run incorrectly asserted `class`
  on the end row; its failure is retained, and the corrected contract passes.
- The operator also completed the upgrade in the visible Kali terminal and
  supplied a screenshot showing resumed peer data. Independent polling saw
  stop/resume and terminal descriptors; the app's local chain verifies. The
  controller reached its ten-minute wait limit before the acknowledgement
  marker arrived (`completed: false`), so this is recorded as human-confirmed
  evidence, not a wholly successful unattended controller run. Remote timestamp
  anchoring could not complete in the deliberately offline guest.

The final installed Kali group passes all five journeys in one run: 100-command
integrity, native nc upgrade, PTY helper/profile removal, actual managed
HTTP/HTTPS plus projection export/shipped verifier/restart, and pane rotation.
This run additionally isolates Electron user data and asserts the packaged
runtime. Its 100-command interval is 83,956ms (84,047ms including enrollment and
verification), measured under concurrent host verification; it supersedes the
earlier timing for this run, not the earlier run's result. HTTP tools were
prepared separately via verified public packages; this is not a successful
guest UI dependency-install or cold-download claim.

Spec 052 T044 remains open for the rest of the manual quickstart, and T045
for the full first-install stopwatch. The ARM64 DEB is an acceptance artifact,
not verification of the published Linux x64 package. Windows portable/native
WSL, macOS actual quarantined download/Dock launch and notarization also remain
separate acceptance requirements. Earlier CI results above belong to bae0415;
new packaging changes require their own head-specific CI result.

## 2026-10-15 installation follow-up

The missing-tool installer now has a fifteen-minute overall bound instead of
three minutes, a visible elapsed wait, keyboard-accessible cancellation and
distinct cancelled/retry state. Navigation away, renderer reload/destruction
and app quit stop only the owned install tree. An installed-app journey
checks both child and grandchild exit while an unrelated process stays alive.
The renderer-reload case first failed with a hidden installer still running;
it is retained as a separate RED case.

A fresh private tool/cache install through the signed macOS candidate took
79,217ms and reached actual HTTP and HTTPS nonce checks using only the private
test-profile CA. This run's network was faster than the earlier eight-minute
download; the speed difference is not attributed to the timer change. An
eight-minute simulated installer remains alive and succeeds, while a hung
installer is stopped at fifteen minutes. Earlier cold-install failures remain
part of the history.

After fixing renderer ownership, the final installed macOS candidate passes
12 journeys, including actual cancellation/navigation/reload of the owned
process tree and a new private cold install taking 119,834ms followed by HTTP
and HTTPS nonce proof. Ten setup/recovery cases in that group mock IPC results;
they are not ten additional real downloads. Final DMG SHA-256:
`86431a33ac5a73dc5b57b6bf98796ba152a5fe0bb123681e7640ed549fdf97a8`.
Strict ad-hoc signature verification passes; this is not notarization. The
79,217ms candidate predates the renderer-reload fix and is historical evidence.

New native x64 CI paths exercise actual DEB installation/removal, the relocated
AppImage wrapper, and the actual Windows self-extracting portable wrapper.
Building those workflows is not a passing result: their head-specific
conclusions and package checksums must be recorded in PR #335. Portable capture
checks builtin output/cast, external PowerShell command/exit, export/verifier
and process-termination/restart; it does not claim graceful portable temporary-
directory cleanup or WSL coverage. Ubuntu x64 results do not replace the full
manual Kali desktop quickstart.

All installed smoke reports pass through scripts/verify-smoke-report.mjs.
Zero tests, skipped tests, flaky/failed tests, absent summary data and any
not-exercised annotation fail the gate. Candidate artifacts remain distinct
from a release. WSL, full manual first-enrollment timing and actual Mac
quarantine/Dock/notarization stay open.

The first native x64 follow-up at ddea520 has an important RED: the DEB installs
and five journeys pass, but its first builtin command is absent from events.
Installed macOS Bash reproduces it: the cast executes the canary at 0.224s,
while hook injection happens at 0.604s. A real prompt was visible during the
fixed 600ms delay. Startup now enqueues the source line before the pane is
returned to the renderer; the package test requires the real output line in
the cast as well as its command/end row. No test sleep is added to mask it.

ddea520 NSIS passes its complete install/capture/export/uninstall flow. Its
portable wrapper launches, but the driver tries to use the terminal while
still on missing-HTTP-tool preparation; the driver now explicitly continues
to independent command proof. The original failed jobs remain evidence, and
AppImage was not reached in that failed DEB run. New native results must be
recorded for the corrected head.

The corrected installed macOS candidate passes all thirteen journeys with Bash
selected, including the immediate first-command output and real HTTP(S),
export/verifier and restart. The JSON gate confirms zero skips/not-exercised;
ten setup/recovery cases use controlled IPC, while the process-lifecycle,
cold-install/HTTP and full package journey are actual installed paths. Cold
installation takes 42,381ms, without attributing network speed to the timer.
The startup-order candidate supersedes the 86431a… candidate; its SHA-256 is
`39acaebdb1b8c85f1be53f2d87a6320752f59216d21f6c1b9b15e5b7cf13a9a6`.
Local ordered gates: 3,605 PASS / 24 SKIP. One prior external Zsh output
downgrade remains in raw evidence; its focused six-test and subsequent full
reruns pass without changes to that adapter. No retrospective cause is claimed.
