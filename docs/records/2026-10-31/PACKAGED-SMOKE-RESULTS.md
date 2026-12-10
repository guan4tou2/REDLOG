# Packaged smoke results — 2026-10-31

> **Status:** record — results of 2026-10-31, for the package and commit each section names  
> **Scope:** installed-package smoke results. Moved on 2026-12-10 from `docs/PACKAGED-SMOKE.md`, where this was the section titled "2026-10-31 v0.18.5 prerelease (closed-beta candidate)". The text is unchanged; only relative links were re-based. "Below" and "above" in it refer to that file as it then was.

## 2026-10-31 v0.18.5 prerelease (closed-beta candidate)

Release commit `0b714911`. The published assets were downloaded and checked
against the release's `SHA256SUMS.txt`:

| Asset | SHA-256 | Checked |
| --- | --- | --- |
| `RedLog.Setup.0.18.5.exe` | `04984f0083ce7c121592cdd62359e3427ee6e4a9e1c2356f9f602e1e8a793576` | downloaded, matches |
| `redlog_0.18.5_amd64.deb` | `ce300555e98bd75a3a2c9ebb90be8673fc0c669e7dca32d733383e7ef09468fc` | downloaded, matches |
| `RedLog-0.18.5-arm64.dmg` | `1122d7f829a36680683bcbb66cf95bba900fe7737ed94c4ed79984aa68f23e4a` | listed only, not downloaded |
| `RedLog-0.18.5-arm64-mac.zip` | `ab6cd4652d375c669a546d6fcbbf53fc0d9146fddfaa4a53a9a34f084bed231e` | listed only, not downloaded |

**Windows x64.** The published NSIS installer was unpacked with 7-Zip
(`$PLUGINSDIR/app-64.7z`), not installed, and `REDLOG_PACKAGED_APP` pointed at
its `RedLog.exe`. `packaged-smoke` passed: health before a project is open,
PowerShell capture with exit evidence, real mitmdump HTTP/HTTPS trusting only
the test-profile CA, export through the shipped verifier, and search after a
restart. `http-body-search`, `first-run` and `filtered-export` against the same
executable: 16 passed. The installer, shortcuts and uninstall are what
[windows-install-smoke run 41179031197](https://github.com/guan4tou2/REDLOG/actions/runs/41179031197)
covers on the same commit (PASS). That run builds its own package from the
commit; it does not install the published file.

**Kali x64, under WSL2 (not a Kali desktop).** The published `.deb` was
unpacked with `dpkg-deb -x` into a temp directory, not installed. Unpacked,
`chrome-sandbox` is not setuid, so the runs set `ELECTRON_DISABLE_SANDBOX=1`;
display was `xvfb-run`. Kali's apt ships mitmproxy 12.2.3 on Python 3.13,
where CI's pip resolves 11.x.

- `packaged-smoke` failed on its first run: the managed proxy reported
  `state: 'failed'` inside the 45-second poll. Terminal capture in the same run
  was recorded. Three later runs passed, one with an extra status read showing
  `running` and `certReady`, two unmodified. The reason for the failure was not
  captured, because the assertion did not print `error`; it does now. The
  cause turned out to be a port collision with a concurrent Windows run (see
  the follow-up below).
- `packaged-session-smoke`, `packaged-command-integrity`, `packaged-nc-upgrade`,
  `http-body-search`, `filtered-export` and `first-run`: 19 passed.
- [linux-install-smoke run 41179031359](https://github.com/guan4tou2/REDLOG/actions/runs/41179031359)
  on the same commit: PASS.

**macOS.** Not run; no macOS host this round. The DMG and ZIP hashes above
come from `SHA256SUMS.txt` only.

**The bash hook inside WSL, mirrored and NAT.** `packaged-smoke` with
`REDLOG_PACKAGED_WSL_DISTRO=kali-linux`, against the unpacked Windows build:

- Under mirrored networking the step failed: `echo wsl-canary` and
  `ls /nonexistent-path-zz` were never recorded. Sourcing the hook runs
  `cmd.exe /c 'echo %USERPROFILE%'` to find the Windows profile, WSL interop
  hands that `cmd.exe` the shell's stdin, and it read the piped script dry;
  only `exit` reached bash. At a real terminal this needs input typed ahead of
  the prompt; anything piped into an interactive bash hits it every time.
  Fixed by giving each of those `cmd.exe` calls `</dev/null`.
- The fixed `shell-common.sh` and `redlog-send.sh` copied over the build's own:
  the WSL step passed under mirrored. That run then failed at the managed
  proxy, which reported `127.0.0.1:6661` already held by another session's
  mitmdump; nothing to do with the hook.
- Then `networkingMode=nat` and `wsl --shutdown` (default gateway
  `172.24.240.1`), with mitmdump left off `PATH`: the whole smoke passed, with
  exit 0 for the canary and 2 for the `ls`.
- Under NAT the API is not reachable from WSL at all. A probe listener on the
  Windows loopback answered neither on `127.0.0.1` nor on the gateway, as
  expected for an API bound to `127.0.0.1`. The events arrived through the
  spool: the hook writes them to `.redlog/pending` in the Windows profile and
  the app replays that every 30 seconds. So NAT captures, but late, and a
  20-second poll in the smoke can lose that race.

**Not covered by any of the above:**
- installing through the NSIS UI or `dpkg -i` on a desktop;
- SmartScreen and Gatekeeper;
- updating from v0.18.4 through electron-updater;
- a native Kali desktop;
- WSL NAT networking.

### Follow-up the same day: real installs

The first item above was then done on the operator's machines; the rest still
stand.

**Windows, upgrade from v0.18.4.** Both published installers were checked
against their release's `SHA256SUMS.txt`. Steps:
1. `RedLog.Setup.0.18.4.exe /S` installed to the default
   `%LOCALAPPDATA%\Programs\RedLog`.
2. `RedLog.Setup.0.18.5.exe /S` upgraded it in place to 0.18.5.
3. The installed `RedLog.exe` ran `packaged-smoke`, `http-body-search`,
   `first-run` and `filtered-export`: 17 passed.
4. `Uninstall RedLog.exe /S` removed the folder, both registry keys and both
   shortcuts. The PowerShell profile was unchanged, and no `~/.redlog` was
   created in the real profile.

What it leaves:
- `%LOCALAPPDATA%\redlog-updater\installer.exe`. This is electron-builder's
  installer copy for differential updates, and uninstall does not touch it.
- The in-app updater does not offer this build to v0.18.4. It runs on Windows
  only and leaves `allowPrerelease` at its default, so it only reads the Latest
  release, v0.18.3. Testers upgrade by running the new installer, as
  `INTERNAL-TESTING.md` says.

**An install folder deeper than about 120 characters cannot be upgraded.** The
first attempt installed under the session's scratch directory (135
characters). The v0.18.5 upgrade then stopped on a dialog even under `/S`:
"無法俺安裝舊的應用程式檔案。請嘗試再次執行安裝程式。: 2". The garbled
「俺安裝」 is electron-builder's own zh-TW string.

How it fails:
- On an upgrade, the old uninstaller renames every file into
  `$PLUGINSDIR\old-install`.
- NSIS `Rename` is limited to `MAX_PATH`.
- The deepest packaged files are 139 characters below the install root, so
  the rename fails and the uninstaller aborts with code 2.
- A plain uninstall from that folder leaves exactly those four files behind.

The four files are MSBuild leftovers that serve no purpose at runtime:
- `better-sqlite3/build/Release/obj/**/*.lastbuildstate`
- `node-pty/.../winpty/src/Release/obj/**/*.tlog`

Excluding them from the package would raise that limit. The default folder
(43 characters) is far below it.

**Kali, under WSL2.** `sudo dpkg -i redlog_0.18.5_amd64.deb` on kali-linux:
- The install linked `/usr/bin/redlog` and installed the desktop entry.
- `chrome-sandbox` was left `0755`, because user namespaces work there.
- The installed `/opt/RedLog/redlog` ran without `ELECTRON_DISABLE_SANDBOX`.
  Every Linux packaged spec, plus search, filtered export and first-run:
  20 passed.
- `dpkg -r` then `dpkg -P` removed the binary, the link, the desktop entry
  and the package record.

**The managed-proxy start failure was a port collision from the test run, not
a cold start.** A cold start was ruled out on Kali, after the WSL page cache
was dropped:
- the first `mitmdump --version` took 7.4 s, against the 30 s readiness limit;
- `packaged-smoke` passed four more cold runs.

The timeline gave the real cause:
- When the Kali run failed, Windows was running `http-body-search`,
  `first-run` and `filtered-export` in the background against the Windows
  build.
- Those specs open a project, and opening a project starts the managed proxy
  on `127.0.0.1:6661`.
- This WSL uses mirrored networking, so the distro shares the Windows
  loopback. Kali's mitmdump could not bind the port Windows already held.
- Every Kali run that passed ran after the Windows runs had finished.

Reproduced on purpose: a Windows listener on `127.0.0.1:6661` and the same Kali
run gave `state: 'failed'` again, with terminal capture intact. This time the
spec printed the reason: "127.0.0.1:6661 is already in use. Change the HTTP
capture port in Settings → Browser, or stop what is using it."

So the product behaved as designed: it refused the port it could not have and
said why. Two consequences:
- Under mirrored networking, a Windows RedLog and a WSL-native RedLog open at
  the same time compete for one port. The second one has to move its HTTP
  capture port.
- Packaged runs on Windows and in a mirrored WSL distro must not overlap.
