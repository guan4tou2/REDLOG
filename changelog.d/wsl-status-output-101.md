- **`redlog status` in a RedLog WSL tab no longer says the output is lost.**
  With WSL in NAT networking a RedLog tab cannot reach the app live, and
  `redlog status` and the once-per-shell notice said the commands' output was
  not kept. In a RedLog tab the tab's own recording keeps it, so both now say
  "their output from this RedLog tab". A terminal outside RedLog still says
  "their output is not". (#101)
