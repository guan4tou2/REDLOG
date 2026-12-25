- **Periodic screenshots are back, off by default.** Settings > Capture >
  Screenshots has a "Take screenshots periodically" switch, with an interval
  (30 s, 1 min, 5 min) and a setting to skip screens that did not change.
  Nothing is taken while recording is paused, and the screenshot storage limit
  applies after each frame. Periodic screenshots are left out of every export;
  to include one, select it on the Timeline and turn off "Excluded from
  export". The export preview says how many automatic screenshots were left out. A project file from
  before 2026-11-18 that still has `screenshot.intervalSec` does not start
  capturing after an upgrade. Automatic screenshots taken before 2026-11-18
  (periodic, on command end, and on idle) are now left out of exports in the
  same way, and are removed first when the screenshot storage limit is
  reached, unless picked. Periodic screenshots do not hide the RedLog window;
  a picked one says on its preview that it may show RedLog's own window.
  (C1.5, owner ruling 2026-12-25 §3 and on #319)
