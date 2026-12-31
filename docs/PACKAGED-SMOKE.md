# Packaged smoke matrix

> **Status:** current  
> **Scope:** which smoke checks each platform's installed artifact must pass. How a release is built is [Releasing](releasing.md); the steps around a release are the [checklist](RELEASE_CHECKLIST.md); the script a person follows on an installed build is [Release smoke](RELEASE-SMOKE-TEST.md)  
> **Last verified:** not re-verified in this pass

Run this after the unit, typecheck and production-build gates. It verifies the
artifact an operator installs, rather than the source checkout.

The [2026-10-24 internal acceptance record](../specs/062-recording-workflow-consolidation/internal-acceptance-20261024.md)
separates each candidate revision, failures, native layout checks and platform
CI results. A green installer workflow does not override a failed supplementary
export journey or certify Gatekeeper, WSL, physical disk-full or actual updates.

| Platform | Package | Required smoke |
| --- | --- | --- |
| macOS arm64 | `.app`, DMG/ZIP | Launch with a clean HOME; confirm the API port/token are created with `0600`; confirm health says no project is open; create a project and install the zsh or bash adapter. |
| Windows x64 | NSIS | Launch with a clean USERPROFILE; create a project; install PowerShell capture; run one command and confirm command and exit evidence. |
| Kali / Debian / Ubuntu x64 | DEB | First launch on a clean desktop, zsh/Bash enrollment, real stdout/stderr/exit and job-control recovery. |
| WSL | Windows install + selected distro | Select the explicit WSL Bash entry; run one command; confirm the Bash adapter is sourced and evidence returns to the Windows project. |

Every packaged build must also run:

```sh
npm run verify:package-resources
```

The gate requires the current bash, zsh and PowerShell adapters, their shared
runtime, the declarative starter pack and evidence verifier. It fails if any removed pre-release
compatibility hook is present.

## v0.18.2 distribution policy

Supported downloads are NSIS, DEB and DMG. The macOS ZIP remains a supplementary
archive. Windows portable and Linux AppImage targets and their active smoke
branches are removed; older results (see [Results](#results)) are historical evidence. Linux
release packaging is required, not best-effort. Release verification rejects a
missing platform, a wrong version, unexpected portable packages and Windows
update metadata whose artifact, size or SHA-512 differs from the installer.
The retained DEB JSON is no longer cleared by a following AppImage journey.

## Results

Results are dated records, not part of this page. A new run gets its own file
under `docs/records/YYYY-MM-DD/`, listed in the [records index](records/README.md).

| Date | Record |
| --- | --- |
| 2026-09-22 | [macOS arm64 result](records/2026-09-22/PACKAGED-SMOKE-RESULTS.md) |
| 2026-10-14 | [Recording candidate](records/2026-10-14/PACKAGED-SMOKE-RESULTS.md) |
| 2026-10-15 | [Superseded candidate; sealed macOS and native Kali; installation follow-up](records/2026-10-15/PACKAGED-SMOKE-RESULTS.md) |
| 2026-10-16 | [Blocked release and macOS PTY correction](records/2026-10-16/PACKAGED-SMOKE-RESULTS.md) |
| 2026-10-31 | [v0.18.5 prerelease (closed-beta candidate) and real installs](records/2026-10-31/PACKAGED-SMOKE-RESULTS.md) |
| 2026-12-27 | [v0.20.0-rc.4 preparation: CI install smoke runs and the manual items still open](records/2026-12-27/RC4-PREPARE.md) |
| 2026-12-31 | [v0.20.0-rc.5 preparation: CI install smoke runs and the manual items still open](records/2026-12-31/RC5-PREPARE.md) |

These were sections of this page until 2026-12-10. A document that says "see
`docs/PACKAGED-SMOKE.md`" for a result from one of those dates means the record
of that date.
