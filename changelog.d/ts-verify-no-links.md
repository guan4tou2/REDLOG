- **The app's bundle verifier no longer follows links inside the bundle.**
  When it checks a bundle folder, it looks at every part of a path before
  reading the file, and treats a symbolic link or junction as a missing file,
  as the offline verifier does. Bundles that RedLog writes contain no links.
