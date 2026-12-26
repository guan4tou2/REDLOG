- **Capture your own browser's traffic.** Settings, Browser, under the
  listener, gives the values to type into FoxyProxy, SwitchyOmega or
  Firefox's manual proxy, each with a copy button, and exports the capture
  CA as a `.pem`. On macOS and Windows RedLog can also trust the CA after a
  confirm that shows its fingerprint: on macOS in the System keychain, for
  SSL only, behind the administrator prompt; on Windows in your own user's
  root store, where Windows asks for its own confirmation. Changes on this
  machine lists the install and removes exactly that certificate. A new
  option marks the traffic Chrome, Edge and Firefox send on their own
  (updates, telemetry, safe-browsing lookups) as personal: recorded, hidden
  by default and left out of exports. RedLog still never opens or changes
  your browser profile.
