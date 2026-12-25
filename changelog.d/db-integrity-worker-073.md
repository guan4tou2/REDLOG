- **Opening a large project no longer freezes the window during the database
  check (Spec 073 FR-039a).** The `quick_check` that runs on every open now runs
  in a worker. The picker shows the database size and the seconds elapsed, and
  offers Cancel while the check only reads; Cancel leaves the project closed
  and unchanged. A rebuild of damaged indexes cannot be cancelled, and the
  picker says so. Nothing of the project starts until the check passes. On a
  1.8 GB database the window answered every 100 ms ping during the check
  (before: one ping, blocked 13 to 19 seconds).
