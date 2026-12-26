- **Periodic screenshots have their own disk budget, and stop when the disk is
  nearly full.** Two new defaults (the owner may change the numbers):
  - Unpicked periodic screenshots are kept under **1 GB** of their own
    (`screenshot.periodic.maxBytes`, 0 for unbounded). Past it the oldest are
    deleted first, with a `screenshot_evicted` audit row marked `budget:
    periodic`. Picked periodic frames and every other screenshot are outside
    this budget; `retention.screenshots` still caps the whole store.
  - When less than **1 GB** is free on the project's disk, periodic capture
    stops itself and Capture Health shows the error. Saving the setting again
    or opening the project restarts it. Screenshots you ask for are not
    affected.
