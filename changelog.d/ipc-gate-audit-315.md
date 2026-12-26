- **The IPC gate checks itself at run time.** After registration, and on
  every new window and frame load, RedLog checks that every IPC listener and
  handler went through the gate. It also checks that no window or frame has a
  listener of its own. A development or CI build stops if one did. A packaged
  build logs the finding and will not open a bundle view. (#315)
