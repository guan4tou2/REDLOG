- **Pivot setups are read by the same tunnel reader the Timeline uses.** An
  out-of-scope `ssh -D`, `sshuttle -r`, `chisel client` or ligolo-ng
  `-connect` is still asked about rather than withheld. That decision now
  comes from the tunnel reader, in the row's recorded shell (POSIX or
  PowerShell). A line the reader refuses (a variable, an option it does not
  know, a PowerShell `&`) is no longer taken for a setup. A setup in a later
  command on the line, or in the `-o DynamicForward` form, is. The tunnel
  reader also reads `ligolo` and `ligolo-ng` as the ligolo-ng agent, so they
  appear on the Timeline and in the HUD. The old regular-expression pivot
  detector is deleted. (Spec 077 T061)
