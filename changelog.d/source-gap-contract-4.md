- **A capture source that stops says so, and every export carries it (#4).**
  The file watcher now records `capture_source_down` when chokidar fails or is
  missing, retries from 2 s up to 60 s, and records `capture_source_up` when it
  is watching again or is switched off. Before, an error after start was
  ignored and the watcher stayed dead in silence. The pair shows as a
  `source-down` interval. A gap row of the new content-free shape
  (`gap_contract: 1`, closed keys, codes and counts only) is exported whatever
  the scope or a do-not-export mark says, and both verifiers fail a bundle
  whose row claims that shape and carries anything else. Existing gap rows are
  judged as before. The export preview counts a source that went down.
