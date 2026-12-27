- **The capture browser no longer waits on the login keychain (#275).** On
  macOS with no usable login keychain, a navigation in RedLog's own browser
  profile could stall or hang with a spinner. That profile now keeps its
  cookies and saved logins with a fixed key instead of the keychain, on Linux
  with Chrome's basic store instead of the desktop keyring. They are then as
  readable as the rest of the project folder. A capture profile made before
  this version loses its cookies and saved logins once. Your own browser
  profile is not changed.
