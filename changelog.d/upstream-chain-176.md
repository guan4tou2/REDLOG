- **Burp Suite or Caido in front of RedLog, with a check.** Settings ▸ Browser
  & HTTP capture shows the upstream proxy settings for Burp Suite and Caido
  that send their traffic, Repeater requests included, on to RedLog's
  listener, and a **Check the chain** button that sends one verification
  request through the Burp or Caido listener and passes only when RedLog
  reports it. (#176)
