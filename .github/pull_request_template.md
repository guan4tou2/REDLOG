## What changed

<!-- One paragraph: what is different, and for whom. -->

## Why

<!-- The problem. Link the issue or the doc section that argues for it. -->

## Verification

- [ ] `npm run build`, then `npm run verify` (all five gates, after `git fetch origin main`)
- [ ] The affected `e2e/<spec>.spec.ts` if the change is visible in the app

What the tests ran against, and on which OS:

<!-- The real shell, PTY, proxy or installed build; or synthetic data and a
     mocked bridge. Say what was not run. See CLAUDE.md, "What a green test has
     and has not run". -->

---

**UI/UX work?** Check the change against
[`docs/UIUX-STANDARD.md`](../docs/UIUX-STANDARD.md); [`DESIGN.md`](../DESIGN.md)
is its summary.
