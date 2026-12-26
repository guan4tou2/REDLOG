# Project runtime and the refactor order — 2026-10-30

> **Status:** current; the step status in the §3 table was last updated 2026-10-31  
> **Scope:** project runtime and the R0–R8 refactor order  
> **Last verified:** 2026-12-25 at `main@bb409ddf`: §4's four R1b changes hold in the code (`upgradeAnchor` takes `dbGeneration()`, `stopProject` stops the capture browser, `currentEngagementId` and the `activeProject` module variable are gone, `main/operator-change.ts` calls `setOperator`); the rest not re-verified in this pass

A review of the proposal to move REDLOG from accumulated features to domain
modules, checked against `main@78a4cbd3`, and the first slice of it (R1a)
built. The proposal's direction is accepted: no rewrite, no new framework, a
modular monolith reached by strangler-fig steps that each merge on their own
and leave every saved project readable. This note records which of its
premises held against the code, what R1a changed, and what comes next.

§1–§4 are agreed. The 2026-10-31 status list that was §4 was removed on
2026-12-25; §4 now keeps the R1b changes it described and its one-at-a-time
rule for `src/main/index.ts`.

## 1. What the proposal got right, checked

| Claim | Checked | Note |
|---|---|---|
| `src/main/index.ts` ≈ 2,127 lines mixing lifecycle, sources and IPC | 2,129 | `startProjectResources` alone is ~470 lines and starts 20+ services |
| `Timeline.tsx` ≈ 2,695 | 2,694 | already has `timeline/` children; split by data responsibility, not by file size |
| `api-server.ts` ≈ 903, `ingest.ts` ≈ 626 | 902, 625 | |
| `src/core/` is flat | 101 entries at the root | move a domain only when its dependencies are already sorted |
| Project lifecycle is coordinated by module variables | yes | `activeProject`, `currentEngagementId`, four timers, and each async continuation's own idea of "still open" |

The proposal names *async work writing to the wrong database after a switch*
as the first thing a runtime boundary buys. That was a prediction. Reading the
continuations that outlive `startProject` turned it into two defects:

- **Scope recompute wrote into the next project.** `runScopeRecompute` reads
  the open database, yields to the loop twice, then writes through `getDB()`.
  `insertEvent` has no project guard. A switch inside either yield put the
  first project's `scope_recomputed` row and its retroactive violations — with
  the first project's engagement id and event ids — into the second project's
  chain. `test/scope-recompute-run.test.ts` "a project switch while it runs"
  reproduced it (`ran: true` against the second database) before the fix.
- **Cast backfill — corrected in R1c.** R1a said the backfill could outlive
  its project and close the next project's index handle. It could not:
  `indexCast` is synchronous, so the loop's `await` only yields to
  microtasks and a switch (an IPC, a later turn) cannot land inside it. R1a's
  test aborted in the same turn, which no real switch does. What was real is
  the cost of that: the whole backfill ran in one turn right after an open and
  held the main process. R1c makes it yield between files, which opens the
  switch window for real, and closes it with the signal and `dbGeneration`.

And one weaker case: the HTTP auto-start guard compared project ids, so after
A → B → A the first A's continuation counted as the second A's attempt.

## 2. R1a: what `ProjectRuntime` is, and is not

`src/core/project-runtime.ts`. One open project as the main process sees it:

- `begin(project, { engagementId, operatorId })` → `ProjectContext { projectId,
  engagementId, operatorId, generation, signal }`, state `opening`. Refuses
  while an open is live: the caller owns the order of a switch.
- `setOperator(context, id)` (R1b): the operator is the one part of an open's
  identity that may change while it stays open. The context is frozen; its
  `operatorId` is a getter, so every holder sees the change from its next
  read. An ended open keeps the operator it ended with.
- `activate(context)` → `active`.
- `close()` aborts the signal, then runs the open's cleanups newest first.
  Every one runs; the first failure is rethrown after the last. An open that
  never reached `active` ends `failed`, not `closed`.
- `isCurrent(context)` for code that cannot take a signal.
- `setInterval` / `setTimeout` / `onStop` against a context. Against an open
  that has already ended, a timer is not started and a cleanup runs at once,
  so a late `.then` cannot leave a timer running into the next project.

Moved onto it in `main/index.ts`: the chain-sample, logged-tier and spool-drain
intervals (three module variables and their clears are gone), the HTTP
auto-start guard, the cast backfill (`signal`), and the scope recompute
(`signal`, new result `superseded`). `stopProject` closes the runtime first,
so nothing the old open started can begin anything new while the rest of it
is taken down.

What it deliberately is not, yet:

- **Not a resource registry.** The proposal's `ManagedResource { start, stop }`
  is the direction, but `stopProject`'s explicit list stays. Its order is a
  contract (terminal bindings finish while the DB is open; the API binding is
  dropped before the spool identity), and moving twenty services behind an
  interface in one change would make that order implicit. Services move onto
  `onStop` one at a time, each with a test that pins its place.
- **Not the identity source** — until R1b-3, which made it one: see §4.
  R1b-4 made it the open project too: `activeProject` is gone.
- **Not a transaction.** Switching stops the old open, then begins the new
  one. A failed open is cleaned up and reported; it does not restore the old
  project. That was already true and is now stated.

## 2b. R1c: the write guard, and what the await audit found

**Guard.** `bindDBEngagement(id)` right after `initDB` in `startProject`;
`closeDB` forgets it. From then, `insertEvent` refuses a row whose explicit
`engagementId` is not the bound one, for both tiers, with a `console.error` —
not `noteDbError`, which would turn the open project's verdict dark when its
own log is fine. An omitted id is stored as `default` as before. In memory,
no schema change. It covers rows only: `chain_anchors`, bookmarks and the
other direct-SQL tables are guarded at their writers below.

It found one legitimate writer first: the updater's restart marker spelled
`engagementId: 'default'` out, which the guard would have refused in every
open project. It now passes the id it was given (none).

**`dbGeneration()`.** Moves on every `closeDB`. Core code that reads, awaits,
then writes and has no runtime signal takes it before the await and compares
after.

**Audit.** Every read → await → write in `src/core` and `src/main`, checked
against a switch landing in the await. Fixed here, each with a test that fails
on `main`:

| Path | What a switch did | Now |
|---|---|---|
| `anchorNow` (anchor loop, `chain:anchorNow`, `POST /api/anchors`) | wrote A's head into B's `chain_anchors` after up to 15 s of calendar waits; B's verify then reads tampering | generation check, returns null |
| anchor and NTP loops' first tick | never stored, so never cancelled: a switch to an air-gapped project inside 30 s / 5 s still sent its chain head to the public calendars, or a time query | stored, cleared by stop |
| CDP navigation poll | the stopped monitor kept A's identity: the navigation was written into B under A's engagement, and the same poll opened tab sockets that kept writing the console into B | stop clears the identity |
| screenshot capture | B got a frame taken in A, `_causes` pointing at A's event, or a row pointing into A's `screenshots/` | generation checked after the grab and after the write; file removed |
| `startManagedHttpCapture` | a start cancelled by the switch was published as B's `http_proxy_failed` | checks its open after each wait, including the port-release wait #464 added |
| `/api/marker`, `/api/bookmarks` (and `/api/sanitize` until Spec 077 T055 removed it) | wrote into B after reading a slow body, with A's operator | same 409 recheck `/api/events` has |
| `bookmarks:create` IPC | a bookmark saved in A landed in B after the 2 s browser query | checks its open after the query |
| cast backfill | see §1 | yields; signal + generation |

Held by the audit: the spool, retention and sample timers (runtime-owned),
process/connection/file/PowerShell monitors (generation guards, identity read
at write time), tailer timers (cleared on stop), IP checks (machine data), `/api/events` and artifact add (already recheck).
`upgradeAnchor` failed closed by accident — its captured handle was closed,
so the write threw. R1b made it deliberate: see §4.

## 3. Order, and what each step must not break

Carried over from the proposal with one change: R1 splits, because the defect
it was meant to prevent is real and smaller than the whole lifecycle.

| Step | Work | Must hold |
|---|---|---|
| **R0** | real-source e2e runs in CI | done (#464) — a skipped real-source spec fails the job |
| **R1a** | runtime generation, signal, owned timers; the two defects above | done (#466) — see §2 |
| R1b | services onto `onStop`, one per change; identity from `current()` | `stopProject` order unchanged, each move pinned by a test; changes 1–4 done, see §4 |
| **R1c** | write guard, `dbGeneration`, the audit's switch-time writes | done (#467) — see §2b |
| R2 | ingest stages made explicit (policy, identity, provenance, enrichment, write, derive, notify) | A→B binding, pause, queue-full gap, unconfirmed delivery, dedup, hash chain — as characterization tests first |
| R3 | `api-server.ts` split by capability, no framework | loopback/host/token/size/project-identity checks stay in one unskippable entry |
| R4 | Timeline query + live admission controller | same query and snapshot give the same rows |
| R5–R8 | navigation contract, settings write controller, cleanup, release acceptance | Spec 064 parity before the main navigation changes |

Not doing, as the proposal argues: Tauri, another database, microservices,
plugin-izing the core, global state stores, a bulk move of `src/core/`, any
evidence-schema change during a refactor.

## 4. R1b: what moved onto the runtime

Each change moved one service, as §3 requires.

**One at a time in `src/main/index.ts`.** R1b and any other change that edits
`src/main/index.ts` run one at a time, not in parallel: #464 and R1c met there
in one function. Specs 071, 072 and 073 cite this rule as this section.

1. **Done.** `upgradeAnchor` takes `dbGeneration` before the calendar waits,
   as `anchorNow` does, and returns null when it moved. `upgradeAllPending`
   stops walking the old project's list at the same point.
2. **Done, by closing rather than restarting.** The capture browser's profile
   is `<project>/browser-profile`, so its cookies and sign-ins are the
   launching engagement's. After a switch it kept sending HTTP into the next
   project through the restarted proxy, while its navigations went
   unrecorded. Re-attaching the CDP monitor would have recorded the next
   project's evidence from the last one's sessions, so `stopProject` stops
   the browser instead. `e2e/capture-browser-project-switch.spec.ts` pins
   this; it is POSIX-only (a `#!/bin/sh` stand-in) and runs in CI.
3. **Identity from the open's context.** `currentEngagementId` and
   `currentOperatorId` are gone. Every capture service holds the open's
   `ProjectContext` by reference and reads the identity when it writes, so
   nothing copies it at configure time. `main/index.ts` reads
   `projectRuntime.current()`, or the opening context inside an open's own
   work. Once `stopProject` has closed the runtime, nothing in `index.ts`
   writes; the services still finish their stop-time writes through the
   context they hold, and the R1c guard refuses anything late.
   Operator changes made in Settings take effect for every source at once
   (`main/operator-change.ts`): the runtime's `setOperator`, the spool
   identity file the shell hooks and HTTP addon stamp from, and the API's
   primary operator (same token, new operator). Events already spooled keep
   the operator they were captured under. The HTTP addon now refuses a
   late event by engagement only, so an operator change in the same
   project is no longer taken for a switch.
4. Done: `activeProject` is retired. `begin` keeps a frozen copy of the
   open's `ProjectMeta`; `project()` returns it from `begin` until `close`
   starts, and `renameProject(context, name)` replaces it for the live open
   only. "Is a project open" and "which one" now have the same answer as
   "which open is this", where the module variable was set after the DB
   opened and cleared near the end of `stopProject`, on moments of its own.
   The one behaviour that moved: the open project reads as none from the
   first line of `stopProject` rather than its last. Nothing in that function
   asks, and nothing asynchronous can run inside it.

Outside the refactor, and not needing `src/main/index.ts`: the rest of the
old repository's #291 (a hard kill loses up to 64 queued events with no
record, the HAR does not carry a stream's end state, soak runs). This was
written 2026-10-31 and not re-checked.
