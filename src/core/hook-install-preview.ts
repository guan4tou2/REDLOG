// What a hook install would do to the operator's own files, read before
// anything is written. Shared by the two installers (host shells in
// hooks-manager, WSL distros in wsl-manager) and by the renderer that shows it.

export interface HookInstallChange {
  /** The file, with `~` for the home directory it is under. */
  file: string
  /** The lines the install appends, in order. */
  lines: string[]
  /** The file does not exist yet and the install creates it. */
  creates: boolean
}

export interface HookInstallPreview {
  /** Empty when everything is already in place: the install changes nothing. */
  changes: HookInstallChange[]
  /** Files the install first takes an earlier RedLog hook line out of: a
   *  retired hook file's, or in a WSL distro another build's. */
  removes: string[]
  /** zsh did not say where it reads .zshrc, so the file named is assumed. */
  guessed: boolean
}
