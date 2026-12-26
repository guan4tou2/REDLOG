- **A pasted screenshot can be taken back for five seconds (C3.4).** ⌘V /
  Ctrl+V on the Screenshots or Evidence page shows "Image pasted" with Undo.
  For those five seconds RedLog does not write the image anywhere: it is not
  on disk, in the chain, in an export or reachable through the local API. Undo
  inside them means it is never recorded, and no deletion row is written.
  After them it is saved as before, as a `screenshot` row that says when it
  was pasted (`captured_at`). Closing or switching the project, or quitting,
  saves what is still waiting first; a crash inside the window loses it. At
  most three pastes (20 MB) wait at a time; past that the oldest is saved at
  once, and one image over 20 MB on its own is saved at once with no Undo
  ("Pasted image saved"). An Undo that comes too late says the image is
  already saved.
- **A paste goes to the project it was made in.** A project switched while
  the clipboard was being read used to receive the pasted image; the paste is
  now refused and says why. A captured frame from another project's session
  is not written either.
