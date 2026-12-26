- **The IPC gate also notices when its first look at windows is pushed
  aside later.** Each new window and each page load checks that the gate's
  first look still runs first, not only at startup, and so does the check
  before a bundle view opens. (#315)
