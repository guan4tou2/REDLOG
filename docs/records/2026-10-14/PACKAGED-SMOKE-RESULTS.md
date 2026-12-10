# Packaged smoke results — 2026-10-14

> **Status:** record — results of 2026-10-14, for the package and commit each section names  
> **Scope:** installed-package smoke results. Moved on 2026-12-10 from `docs/PACKAGED-SMOKE.md`, where this was the section titled "2026-10-14 recording candidate". The text is unchanged; only relative links were re-based. "Below" and "above" in it refer to that file as it then was.

## 2026-10-14 recording candidate

The macOS ARM candidate DMG was mounted read-only, copied into an isolated
install folder and launched with isolated HOME/USERPROFILE. Tests exercised
actual shell stdout/stderr/exits, five explicit PTY sessions, builtin casts,
HTTP/HTTPS nonce checks using only the test-profile CA, sidecars, approved-plan
export, the shipped projection verifier, restart search and setup recovery.
This host was not a wholly clean OS; actual missing mitmdump was tested through
isolated tool/cache directories. Download quarantine/Gatekeeper/Dock launch
and notarization are not certified by this run.

Kali 2026.3 ARM container tests exercised Zsh stdout/stderr/exit and Bash
transport. This is not a Kali desktop installer result. Native WSL is not
available locally. The Windows NSIS workflow now exists on main (#334); its
current candidate run/conclusion must be recorded before calling Windows
acceptance complete. Do not infer success from a workflow file alone.

Windows main baseline 5be8f480: [NSIS clean-runner run 38500472248](https://github.com/guan4tou2/REDLOG/actions/runs/38500472248)
PASS. Build, clean-machine precondition, silent install, runner-profile first
launch, installed-app capture/export/HTTP smoke, no unexpected skipped steps
and silent uninstall all passed. This validates that baseline; the closeout
candidate still needs its own workflow conclusion. Native WSL was not included.

The direct FirstRun/enrollment/I/O launchers now honor REDLOG_PACKAGED_APP and
assert app.isPackaged. Their earlier combined source/package results are not
counted as wholly installed-app runs. Preparation/proof checks follow the real
missing-tool skip or the prepared host's automatic transition. Cast geometry
is checked through the recorded session's castPath, not a retired filename.
The shipped verifier case records eligible commands before and after a real
loopback flow. Current candidate results and exact CI revisions are in
PR #335 of the repository before 2026-12-09; a previous head's green
run does not validate later capture changes.
