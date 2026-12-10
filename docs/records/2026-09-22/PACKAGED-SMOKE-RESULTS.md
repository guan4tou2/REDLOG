# Packaged smoke results — 2026-09-22

> **Status:** record — results of 2026-09-22, for the package and commit each section names  
> **Scope:** installed-package smoke results. Moved on 2026-12-10 from `docs/PACKAGED-SMOKE.md`, where this was the section titled "2026-09-22 macOS arm64 result". The text is unchanged; only relative links were re-based. "Below" and "above" in it refer to that file as it then was.

## 2026-09-22 macOS arm64 result

- Unpacked app generated with Electron Builder 26.15.3 and Electron 44.4.1.
- Packaged app launched successfully from `dist/mac-arm64` with a clean HOME.
- API port and token were created with mode `0600`.
- `/api/health` returns `200` with `ok: true, projectOpen: false` at the
  picker. A running API is not a capture-ready project.
- Packaged resource contract passed; removed compatibility hooks were absent.

Windows NSIS/portable and WSL remain release-matrix checks and are not claimed
as verified by the macOS run.
