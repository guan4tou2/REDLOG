- **A transcript RedLog cannot open for a moment is not read again from its
  start.** On a share that changes file ids, such as `\\wsl.localhost`, one
  failed read of an AI transcript's first bytes counted as a replaced file.
  RedLog then saved a second full copy of it. Now RedLog keeps its place and
  tries until it can read the file. If a pause drops turns it could not read,
  or the file may have been replaced meanwhile, the record says so. (#302)
