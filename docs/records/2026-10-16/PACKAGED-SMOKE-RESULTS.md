# Packaged smoke results — 2026-10-16

> **Status:** record — results of 2026-10-16, for the package and commit each section names  
> **Scope:** installed-package smoke results. Moved on 2026-12-10 from `docs/PACKAGED-SMOKE.md`, where this was the section titled "2026-10-16 blocked release and macOS PTY correction". The text is unchanged; only relative links were re-based. "Below" and "above" in it refer to that file as it then was.

## 2026-10-16 blocked release and macOS PTY correction

v0.18.1 was tagged but its macOS unit/PTY gate failed, so it did not publish
installers. The short-command loss was reproduced on a real macOS PTY: closing
the last slave before reading flushes queued output. The relay now retains its
slave copies until completion and queue drain; a deterministic RED/GREEN test
and all 52 focused boundary/capture/job-control assertions pass. The v0.18.1
tag and failed logs remain intact. v0.18.2 supersedes that unpublished attempt.
