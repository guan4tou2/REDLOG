- **A damaged project database is checked for on every open, and can be
  recovered into a copy (Spec 073 FR-039a).** Each open runs SQLite's
  `quick_check` before anything reads or writes the database. When every problem
  is inside an index, the index is rebuilt in place (`REINDEX`, recorded in
  `integrity-log.jsonl`) and the project opens. Otherwise it is not opened and
  nothing in it is changed. "Recover into a copy…" in a project's menu copies
  every row that can still be read into a new folder, with
  `recovery-report.json`: rows kept and the rowids that could not be read,
  every break in the chain of what was kept, and the signing-key changes kept.
  The copy is a backup folder, so "Restore from backup" opens it as a project.
  On a 1.8 GB database the check adds about 4.6 seconds to an open.
