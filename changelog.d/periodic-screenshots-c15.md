- **Periodic screenshots are back, off by default.** Settings > Capture >
  Screenshots has a "Take screenshots periodically" switch, with an interval
  (30 s, 1 min, 5 min) and a setting to skip screens that did not change.
  Nothing is taken while recording is paused, and the screenshot storage limit
  applies after each frame. Periodic screenshots are left out of every export;
  to include one, select it on the Timeline and turn off "Excluded from
  export". The export preview says how many were left out. A project file from
  before 2026-11-18 that still has `screenshot.intervalSec` does not start
  capturing after an upgrade. Screenshots taken before 2026-11-18 with the
  `periodic` trigger are now left out of exports as well. (C1.5, owner ruling
  2026-12-25 §3)
