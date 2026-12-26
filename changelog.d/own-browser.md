- **Capture your own browser's traffic.** Settings, Browser, under the
  listener, gives the values to type into FoxyProxy, SwitchyOmega or
  Firefox's manual proxy, each with a copy button, and exports the capture
  CA as a `.pem`. On macOS and Windows RedLog can also put the CA in the
  system store (the System keychain, or Local Machine root) after a confirm
  that shows its fingerprint and the OS's administrator prompt. Changes on
  this machine lists the install and removes exactly that certificate. A
  new option marks the traffic Chrome, Edge and Firefox send on their own
  (updates, telemetry, safe-browsing lookups) as personal: recorded, hidden
  by default and left out of exports. RedLog still never opens or changes your browser profile.
