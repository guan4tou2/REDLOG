# Working in this repository

UI copy rules and the Electron sandbox note live in `AGENTS.md` and apply to
every agent, including Claude Code.
The single global UI/UX standard is `docs/UIUX-STANDARD.md`; `AGENTS.md`
§"Which document is authoritative" says which documents may be relied on.

## Before you push

Run all five, in this order: `npm run verify` is this one line and nothing
else. `npm test` passing is not the bar — CI runs three gates that Vitest does
not, and each has caught a real problem that a green suite did not.

```bash
npm run verify   # typecheck && verify:specs && verify:architecture && verify:i18n && npm test
```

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

### A gate green on main may never have run

`verify:i18n` compares HEAD against its merge base with `origin/main`. On `main`
that base **is** HEAD, so it resolves trivially and passes on any checkout, however
shallow. On a branch it needs real history on **both** sides — and when it
shipped, `actions/checkout` was at its default `fetch-depth: 1`, so the branch
had one commit for that base to be found against. Green on main, red on every
PR, which is the only place it does any work.

Two things follow for any gate that compares against another ref:

- Judge it by a run on a **branch**. A green tick on `main` can mean the
  comparison was free.
- `--depth` on a fetch is not a cheaper `fetch-depth`. On a complete clone
  `git fetch --depth=N` makes that ref **shallow again** and takes the merge
  base back out. Deepen at the checkout, and leave `--depth` off the fetch.

### A skipped gate hides what is behind it

`e2e` used to need every unit leg, and was skipped, not queued, when one failed
— so a red gate was also a blindfold. While the i18n gate was failing on every
PR, `e2e/screenshot-capture.spec.ts` was red on `main` and nobody saw it: there
had not been a completed e2e run to look at. Both halves of that were found in
one afternoon, and they were the same fault seen from two ends.

So `e2e` no longer waits for `unit`: the two run side by side and each reports
on its own. The steps *inside* a unit leg are still ordered — a typecheck
failure stops that leg before Vitest — so within a leg the rule still holds:
when a step has been red for a while, assume the ones after it have been
reporting nothing, and read the first full run after the fix as new information
rather than a regression.

On a PR a new push cancels the run in progress. On `main` it does not: each
merge gets its own run, so every commit on `main` has been checked whole.

### A skipped test is counted, per OS

A skip reports green. `test/csp-production.test.ts` checked the built renderer
and skipped on every leg for as long as the build ran after Vitest; 78 files
caught *any* import error and skipped, so a `ReferenceError` in a src module
turned a whole file grey. Both were green runs that had checked less than they
said.

So each unit leg now builds first. Vitest on each OS is split into shards
(`unit (<os>, n/m)`), and a sixth gate, `scripts/verify-skip-baseline.mjs`,
runs in `unit skips (<os>)` against all of that OS's shard reports together —
also when Vitest failed, and it fails when a shard's report is missing. It
fails when that OS skips more than `test/skip-baseline.json`
records, when a new file starts skipping, or when a `mustRun` file skips. Fewer
skips print a notice: lower the baseline in the same change.

Unlike `verify:i18n` it compares against a file in the repository, not another
ref, so it means the same on `main` as on a branch. It is a CI step, not one of
the five above: the counts are per runner image, and a laptop skips a
different set. To see what it will say, run Vitest with `CI=1` and then
`node scripts/verify-skip-baseline.mjs --platform <linux|darwin|win32>`.

A new test that needs something from the machine asks
`requires('<capability>')` (`test/helpers/requires.ts`) instead of wrapping its
imports in a `try`. Locally a missing capability skips and says why; in CI
(`REDLOG_CI_CAPABILITIES=1`) one that `test/capabilities.json` marks
`required` fails the file. Keep the import of the code under test outside any
`try` — an import that throws is a failure, not a skip.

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

**A branch that has been merged once stops being watched.** `refactor/
onboarding-controls` went to `main` through #261 and was then kept as the
integration branch for the causal-graph work. Four commits landed on it over
the following week, through two more PRs that targeted *it* rather than `main`,
and nobody opened a PR for the result — so that work sat finished, green and
unreachable until someone went looking for open PRs and found none.

Nothing was wrong with any single step. Reusing the branch was reasonable, and
each PR into it was correctly targeted. What went missing is that a merged
branch no longer appears in anyone's list of things with somewhere to go.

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
commits carried content their authors never staged.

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

Do not `git add -A` or `git add .`. Parallel sessions write to this checkout,
and both of this session's accidental commits of other people's work came from
staging everything. Name the paths.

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
