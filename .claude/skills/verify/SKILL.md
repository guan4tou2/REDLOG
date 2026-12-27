---
name: verify
description: Prove a RedLog change works in the real app. Use after changing src/, hooks/, cli/ or plugins, before claiming it is done, committing it or opening a PR.
---

# Verify a RedLog change

Show the behaviour an operator would see. A green suite is not that. Start from
`git diff --stat origin/main` and pick the smallest layer that proves the change;
`docs/TESTING.md` owns the full list.

## 1. While editing

- One behaviour: `npx vitest run test/<file>.test.ts`
- Everything the change reaches: `heavy npm run test:changed`
- The offline track: `heavy npm run test:unit`. It holds every file that starts
  no process, opens no socket and watches no file, so it is the one wider run a
  command sandbox can do. The shell, PTY and loopback files are
  `npm run test:native`: run the ones the change reaches outside the sandbox
  (`docs/TESTING.md` §"Two tracks").
- `npm run typecheck` before trusting any test result.

Do not run the whole suite locally. CI runs it on every PR, on more platforms
than this machine has.

## 2. Drive the app

```sh
heavy npm run build
npx playwright test e2e/<journey>.spec.ts --reporter=line
```

- Pick the journey from the table in `docs/TESTING.md`. The specs launch the
  built app, so rebuild after every source change.
- Run one Playwright process at a time. The app holds a single-instance lock and
  binds the API port.
- Use the e2e helpers, which start with a temporary home. Never point a test at
  the real `~/.redlog`: it holds the operator's evidence.
- No journey covers it? Extend the nearest spec, or say it was not exercised.

## 3. Try to break it

Pick what applies: pause then resume, switch project mid-operation, restart the
app, empty project, a failed query, a capped result, a full disk. An error must
not look like an empty result (Constitution VI).

For export, search or capture changes, also compare the preview with the file
actually produced, and check that masked values are absent from it.

## 4. Before pushing

The full suite runs on GitHub CI, not here.

```sh
git fetch origin main
npm run typecheck
heavy npm run test:unit          # the offline track; passes inside a command sandbox
heavy npm run test:changed       # or the single affected files
```

Plus the affected e2e specs from section 2. Then:

1. Push and open a **draft** PR; CI runs `npm run verify` and e2e on every
   platform. Push a coherent step, not every commit: the macOS runners queue.
2. When CI fails, rerun only the failing files locally.
3. Merge only when CI is fully green. A local result never replaces it.

Real macOS desktop operations and installed-package acceptance stay local.
`heavy` queues heavy runs across all worktrees on this machine; if it does not
exist, run without it.

## 5. Report

- Commands run, with passed, failed and skipped counts.
- What the app did, with a screenshot path or the relevant output.
- What was not verified, and why. A skip is not a pass.
