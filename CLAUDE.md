# Working in this repository

UI copy rules and the Electron sandbox note live in `AGENTS.md` and apply to
every agent, including Claude Code.
The single global UI/UX standard is `docs/UIUX-STANDARD.md`; `AGENTS.md`
§"Which document is authoritative" says which documents may be relied on.

## Before you start

`git fetch origin main`, then read the rules, the status page and the code from
`origin/main` or from a worktree cut from it. Merges happen on GitHub and do not
move the primary checkout, so its files, this one included, can be far behind.

What is true now is in `docs/CURRENT-STATUS.md`, what comes next is in
`docs/WORK-PLAN.md`, and every other document is found from `docs/README.md`.

Before changing a module listed in `docs/postmortems/README.md`, read its
postmortem: each one names the guard that now catches that regression.
Do not add a top-level page or a settings page, or anything that serves neither
"records completely" nor "no manual notes"; the cut list is
`docs/records/2026-12-24/MASTER-BACKLOG.md` §三 (see `AGENTS.md`).

## Before you push

To prove a change works in the real app before you claim it is done, follow the
`verify` skill (`.claude/skills/verify/SKILL.md`). A change to an area that
`docs/SECURITY.md` lists under "Changes that need a failing test first and a
second reviewer" gets a failing test before the fix and a second reviewer.

The full suite runs on GitHub CI, not on this machine (owner decision,
2026-12-25). Locally:

```bash
git fetch origin main
npm run typecheck
npm run test:unit                  # the offline track; also passes inside a command sandbox
npm run test:changed               # or one file: npx vitest run test/<file>.test.ts
npm run build && npx playwright test e2e/<spec>.spec.ts --reporter=line   # only the affected e2e specs
```

1. Run only typecheck and the tests the change reaches: `test:changed` or the
   single files, and the affected e2e specs. `npm run test:unit` is the default
   wider local run: every file that starts no process, opens no socket and
   watches no file, so it needs no shell, PTY or port. The rest is
   `npm run test:native`; run the native files the change reaches outside the
   sandbox. [Testing](docs/TESTING.md) §"Two tracks" says how a file gets a
   track.
2. Push early and open a **draft** PR. GitHub CI runs the full gates
   (`npm run verify`: typecheck, verify:specs, verify:architecture,
   verify:i18n, npm test) and e2e on every platform.
3. When CI fails, rerun only the failing files locally, fix, push again.
4. A PR merges only when CI is fully green. A local result never stands in for
   a CI result.

Push a coherent step, not every commit: each push starts the whole matrix, and
the macOS runners queue. What CI cannot do stays local: operations that need a
real macOS desktop, and installed-package acceptance ([Testing](docs/TESTING.md)).
A full local `npm run verify` is still allowed, run through `heavy`, but it is
no longer the bar before a push.

`npm run verify` is the five gates in CI's order. `npm test` passing is not the
bar — CI runs three gates that Vitest does not, and each has caught a real
problem that a green suite did not. The build comes first because the CSP and
bundle checks read its output; locally they skip without it.

The order is CI's, and it is deliberate:

- **typecheck** first, because a type error makes every test result suspect. It
  is also the guard Vitest cannot be: a name used but never imported typechecks
  as an error and *runs* as a `ReferenceError`. One such import went missing in
  the scope-recompute work and stopped capture for three commits.
- **verify:specs** — spec statuses are known, a Verified spec carries its tasks,
  plan and verification record, and the executable aliases are current.
- **verify:architecture** — every export is reachable from production code. This
  is how dead code is found here. Deleting a feature usually orphans something
  one file away from the thing you deleted, and nothing else will tell you.
- **verify:i18n** — nothing in `test/` or `e2e/` asserts a UI string this branch
  deleted. Typecheck cannot see a string literal in a test, and the i18n key
  test checks the opposite direction, so until this existed the only thing that
  caught it was a full e2e round — six minutes in, and only when every gate
  before it was green. It compares against the merge base with `origin/main`,
  so a stale `origin/main` checks less than you think; `git fetch` first.
- **npm test** last.

A green `npm test` with a red gate is the normal shape of this mistake, because
the gates check things tests structurally cannot.

### Reading a gate's result

`docs/TESTING.md` §"Why the gates run this way" has the failures behind these.

- **Judge a gate that compares against another ref by a run on a branch.** On
  `main`, `verify:i18n` compares HEAD with itself and always passes.
- **Do not put `--depth` on a fetch in CI.** On a complete clone it makes that
  ref shallow and removes the merge base. Deepen at the checkout instead.
- **When a step has been red for a while, assume the ones after it reported
  nothing.** Read the first full run after the fix as new information, not as a
  regression. `e2e` does not wait for `unit`; the steps inside a unit leg do
  wait for each other.
- **A skip reports green, so skips are counted per OS.** Vitest runs in
  shards (`unit (<os>, n/m)`), and `unit skips (<os>)` reads all of that OS's
  shard reports together. It fails when a report is missing, or when the OS
  skips more than `test/skip-baseline.json` records. Fewer skips print a
  notice: lower the baseline in the same change.
- **A test that needs something from the machine asks
  `requires('<capability>')`** (`test/helpers/requires.ts`). Keep the import of
  the code under test outside any `try` — an import that throws is a failure,
  not a skip.

### The known flake

The unit suite has an intermittent failure that lands on a **different file each
run**, passes in isolation, and shows up roughly once in ten. It is documented
in `.github/workflows/ci.yml`. If a failure matches that shape — a file you did
not touch, green on a re-run — it is this and not you. If it does not match that
shape, it is you.

## e2e

CI runs e2e on **ubuntu only**, which means two things:

- A spec can be POSIX-only without anyone noticing. Several use `#!/bin/sh`
  fixtures. If you are on Windows and one fails on its fixture rather than on
  the behaviour, make the spec say so with `test.skip(process.platform === 'win32', …)`
  rather than leaving it failing locally.
- A spec that only fails on Windows or macOS never shows up in CI at all. Run
  the spec yourself before a large branch goes up:

```bash
npm run build && npx playwright test e2e/<spec>.spec.ts --reporter=line
```

CI splits the suite by spec file across three runners, checks `e2e (1/3)` to
`e2e (3/3)`, each with its own `e2e-artifacts-<n>` on failure. A failing shard
names its spec; run that spec as above rather than the shard. A spec that
passes alone and fails in its shard depends on an earlier spec's leftovers —
`--shard=<n>/3` locally runs the same files in the same order.

### A bare "Test timeout exceeded" names nothing — make it name something

A spec that fails with only `Test timeout of N exceeded`, no locator and no call
log, usually did **not** hang where the timeout says. The assertion failed, the
`finally` ran `await app.close()` against an app left in the broken state, the
close did not return, and the teardown ate the rest of the budget before the
real error could be reported. `Worker teardown timeout` beside it is the tell.

Do not start by bisecting the hang. Make the error speak first:

```ts
} catch (e) {
  console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
  throw e
} finally {
  await app.close()
}
```

Three separate real failures hid behind one bare timeout in
`managed-http-capture.spec.ts` for as long as nobody did this.

A fixture that outlives a signal makes the same mess: a `#!/bin/sh` loop around
`sleep` cannot act on SIGTERM until the current `sleep` returns, and leaves a
grandchild behind. `exec` the long-running command instead, so the stand-in is
one process that dies when it is told to.

### Measuring geometry in e2e

The app renders at `body { zoom }` (default 0.9). `getBoundingClientRect()`
returns **device** pixels; `offsetLeft`, `offsetWidth` and `clientWidth` return
**CSS** pixels. Mixing them silently scales one side of a comparison by the zoom
factor — a dot at 1898 inside a 2000px track reads as 98px outside it. Pick one
family and stay in it; `offset*` is usually the one you want.

## React

**Never declare a component inside another component's body.** A function
defined there is a new type on every render, so React unmounts and remounts its
entire subtree each time. Three things follow, and only the first is obvious:

- focus and state are lost on the keystroke that caused the render
- Fast Refresh cannot reconcile the old tree against the new one, so a panel
  renders part of itself and stops — which is how this was reported, not as a
  focus bug
- it is invisible in tests, because a test renders once

Declare them at module scope and pass what they closed over. `ExportMenu` had
three such components and shipped broken; the unit suite was green.

The same shape, different symptom: anything a component reads at render time
must exist before the render that reads it. This repo has been bitten by both
the TDZ version (a `const` below the JSX that uses it — see the contract note
in `Timeline.tsx`) and the stale-bridge version (a renderer calling a preload
method that the running window's preload predates; it needs a full reload, not
HMR).

## Branches

**A branch that has been merged once stops being watched.** It no longer appears
in anyone's list of things with somewhere to go, so work that lands on it
afterwards, even through a green and correctly targeted PR, can sit finished and
never reach `main`.

- Before merging a PR, read its **base**. `gh pr view <n> --json baseRefName`.
  A PR into a feature branch is a normal thing to want; it is also the thing
  that quietly needs a second PR afterwards, and "it was green so I merged it"
  is not the same as "it reached main".
- After merging a branch to `main`, **start the next change from a new branch**
  off the new `main`. If a branch is deliberately kept as an integration point,
  it needs its own open PR to `main` the whole time, so it stays on the list.
- `git log --oneline origin/main..origin/<branch>` on a branch you thought was
  finished is the cheap check.

**Never force-push a shared branch.** Several branches here are checked out in
other sessions' worktrees (`git worktree list`), and a rewrite strands them. To
bring one up to date, merge `main` *into* it on a branch of your own and push
that as a fast-forward — no history is rewritten and the other worktree is
merely behind.

**Commit in a worktree, never in the primary checkout.** The primary checkout
is where the app is run from. Every change is made in a linked worktree
(`git worktree add <dir> -b <branch> origin/main`), which has its own index, its
own working tree and its own `HEAD`: nothing a session stages or switches there
reaches another session. Several sessions once shared the primary checkout, and
commits carried content their authors never staged. If a sandbox refuses the
command, see `AGENTS.md` §"Creating a worktree from an agent sandbox".

`.githooks/pre-commit` refuses a commit in the primary checkout. It takes effect
in a clone where it is switched on:

```bash
git config core.hooksPath .githooks
```

`REDLOG_ALLOW_PRIMARY_COMMIT=1 git commit …` lets one commit through. The hook
stops `git commit` and nothing else: `git checkout`, `commit-tree` and
`update-ref` still work there. So do not switch the primary checkout's branch,
and only ever move your own ref — `update-ref`, `checkout -B` and `reset` on a
branch someone else opened silently relocate their work.

**Every session here commits as the same git identity**, so `git log --author`
and the blame on a line tell you nothing about which session wrote it. Do not
attribute a commit from the author field — check the branch it is on, its
timestamp, and what it actually contains. Two misattributions in one afternoon
came from reading the author and stopping there.

### Shared records and cleanup

When parallel branches need a dated record, keep their notes in the respective
specs until integration. Add the dated summary once, using the latest main
to check numbering and links. Preserve existing decisions and their numbers.
UI decisions belong in `docs/UIUX-STANDARD.md`.

After a merge, check the merge commit's main CI and fetch the remote refs.
Before removing a worktree, verify its tip is in main, inspect untracked and
ignored files, and preserve any reports linked from the review. Remove only
the approved worktree and its merged branch without force. Leave a branch
with new commits in place.

## Token economy

`rtk` (see [docs/TOKEN-SAVING-TOOLS.md](docs/TOKEN-SAVING-TOOLS.md)) may be used
for read-only exploration: `rtk git status`, `rtk git log`, `rtk ls`. It
compresses output, and compression drops detail.

**Never put it in front of a gate, a test runner or a CI log** — `typecheck`,
`verify:*`, `vitest`, `playwright`, `gh run view --log-failed`. A failure is
diagnosed from the whole line, and a collapsed pass count shows none of it. If a
result disagrees with what you expect, rerun without `rtk` (or `rtk bypass`)
before concluding anything.

## Staging

Do not `git add -A` or `git add .`. Name the paths. A worktree can hold files the
commit is not about: build output, reports, another session's unfinished work when
a worktree is handed over.

## Commit authorship

The contributor list of this repository is `guan4tou2` and nobody else. The
repository was replaced on 2026-12-09 to make that true
(`docs/records/2026-12-09/REPO-MIGRATION.md`), and one commit undoes it.

- **No `Co-Authored-By:` line in a commit message** — not for Claude, Codex or
  any other tool. This overrides whatever attribution line a harness adds by
  default. Put the rule in every brief handed to a writer.
- The author and the committer are the git identity of this clone. No
  `--author`, no bot identity.
- A Dependabot PR's commit is authored by `dependabot[bot]`. Merged as it
  stands, the bot is a contributor again. Make the same bump on a branch of
  your own and close the bot's PR.
- A clone from before the migration still holds the old history: old tags,
  and branches cut from the old `main`. Never `git push --tags`, and never push
  one of those branches. Start from the new `origin/main`.
- A `#number` or a commit SHA written before 2026-12-09 belongs to the old
  repository. The migration record has the table of old and new issue numbers.

## What a green test has and has not run

A test that passes on synthetic events or a mocked bridge has checked the code
that handles those events. It has not checked that a real shell, PTY or proxy
produces them.

`v0.20.0-rc.2` was released before anyone had installed it. Installed on
Windows the same day, its built-in terminal recorded 0 bytes of output for
every PowerShell and WSL command
(`docs/records/2026-12-11/WINDOWS-ACCEPTANCE-rc2.md` §3). No unit leg could
have said so: the tests that drive a real PTY skip on Windows, where
`test/capabilities.json` marks `pty` absent.

So a PR says which of the two it ran: the real shell, PTY, proxy or installed
build, and on which OS; or synthetic data and a mocked bridge. "Tests pass" on
a change to capture means the second unless it says the first.

## Changing behaviour

When a change replaces a contract rather than fixing a defect, the specs that
assert the old contract are part of the change — not follow-up work. e2e will
find them, but only after a full CI round trip, and only if the gates above let
it run.
