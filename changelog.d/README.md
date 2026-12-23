# Changelog fragments

A PR that changes what someone using RedLog sees adds **one new file here**
instead of editing `CHANGELOG.md`: `changelog.d/<branch-or-issue>.md`, holding
the entry exactly as it should read under Unreleased.

```md
- **The verify line counts the walk.** While the chain is checked, the
  Evidence line says how many events it has walked of how many. (#192)
```

Every PR used to add its entry at the top of Unreleased, so each merge left
every other open PR conflicting in `CHANGELOG.md`, and each conflict cost a
full CI round. A new file conflicts with nothing.

`npm run changelog:fold` moves the fragments into Unreleased, newest first by
the commit that added each one, and deletes them. Run it when cutting a
release (`docs/RELEASE_CHECKLIST.md`), and commit the result in its own PR.
