- **A pasted screenshot can be taken back for five seconds (C3.4).** ⌘V /
  Ctrl+V on the Screenshots or Evidence page shows "Image pasted" with Undo.
  For those five seconds the image is only in RedLog's memory: nothing is on
  disk, in the chain, in an export or reachable through the local API. Undo
  inside them means it was never recorded, with no deletion row. After them
  it is saved as before, as a `screenshot` row that says when it was pasted
  (`captured_at`). Closing or switching the project, or quitting, saves what is
  still waiting first; a crash inside the window loses it. At most three
  pastes (20 MB) wait at a time; past that the oldest is saved at once. An
  Undo that comes too late says the image is already saved.
